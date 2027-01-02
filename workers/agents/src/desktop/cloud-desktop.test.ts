import { readFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mintInternalToken, signInternalRequest } from "@naelao/http";
import { EntitlementsChecker, executionProfileCreditsPerHour } from "@naelao/entitlements";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class { constructor(public ctx: unknown, public env: unknown) {} },
  WorkerEntrypoint: class {},
}));
const budget = vi.hoisted(() => ({ reserve: vi.fn(async () => "r"), finalize: vi.fn(async () => undefined) }));
vi.mock("../workflows/report-infra-usage.js", () => ({ reserveWorkflowBudget: budget.reserve, finalizeWorkflowBudget: budget.finalize }));

import { CloudDesktopDO, callCloudDesktop, type DesktopCall } from "./CloudDesktopDO.js";
import { DesktopEgress, refusedDesktopRequest } from "./desktop-egress.js";

const SECRET = "test-secret-test-secret-test-secret";

function harness(tier = "growth", person: Record<string, unknown> | null = null) {
  vi.spyOn(EntitlementsChecker.prototype, "getTenantTier").mockResolvedValue(tier as never);
  const store = new Map<string, unknown>(), alarms: number[] = [], sent: unknown[] = [], admissions: number[] = [];
  const container = {
    running: false, images: { base: "image" },
    start: vi.fn(() => { container.running = true; }),
    destroy: vi.fn(async () => { container.running = false; }),
    getTcpPort: () => ({ fetch: async (url: Request | string, init?: RequestInit) => {
      if (String(url).endsWith("/screen")) sent.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true, result: { data: "aGk=", width: 1280, height: 800 } });
    } }),
    interceptAllOutboundHttp: vi.fn(async () => undefined),
    interceptOutboundHttps: vi.fn(async () => undefined),
    setInactivityTimeout: vi.fn(async () => undefined),
  };
  const ctx = { container, exports: { DesktopEgress: () => "egress" }, storage: {
    get: async (key: string) => structuredClone(store.get(key)),
    put: async (key: string, value: unknown) => void store.set(key, structuredClone(value)),
    delete: async (key: string) => void store.delete(key),
    setAlarm: async (at: number) => void alarms.push(at),
    deleteAlarm: async () => undefined,
  } };
  const env = { PLATFORM_SECRET: SECRET, CLOUD_DESKTOP_ENABLED: "true",
    PLATFORM_DB: { prepare: (sql: string) => ({ bind: () => ({ first: async () => sql.includes("product_end_users") ? (person ? { person: "u", ...person } : null) : { id: "s" }, all: async () => ({ results: [] }) }) }) },
    CONCURRENCY_DO: { idFromName: (n: string) => n, get: () => ({ fetch: async (request: Request) => {
      if (!request.url.endsWith("request")) return Response.json({ released: true });
      const { ttl_ms } = await request.json<{ ttl_ms: number }>();
      admissions.push(ttl_ms);
      // ConcurrencyDO's own limit.
      return ttl_ms > 10 * 60_000 ? new Response("{}", { status: 400 }) : Response.json({ status: "admitted", fencing_token: 1 });
    } }) } };
  const desktop = new CloudDesktopDO(ctx as never, env as never);
  const call = async (path: string, extra: Partial<DesktopCall> = {}) => {
    const body: DesktopCall = { tenantId: "t", spaceId: "s", projectId: "p", userId: "u", by: "person", ...extra };
    const request = new Request("http://desktop-do" + path, { method: "POST", body: JSON.stringify(body),
      headers: { "x-naelao-tenant-id": body.tenantId, "x-naelao-internal-token": await mintInternalToken(SECRET, body.tenantId) } });
    return (await desktop.fetch(await signInternalRequest(request, SECRET))).json<Record<string, unknown>>();
  };
  return { call, container, desktop, store, sent, admissions };
}
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); budget.reserve.mockClear(); budget.finalize.mockClear(); });

describe("cloud desktop", () => {
  it("stays off when a person only looks, and starts for a bot's first look with no direct internet", async () => {
    const h = harness();
    expect(await h.call("/screen")).toMatchObject({ ok: false, error: "desktop_off" });
    expect(await h.call("/screen", { by: "bot", input: { type: "click", x: 1, y: 1 } })).toMatchObject({ error: "desktop_off" });
    expect(h.container.start).not.toHaveBeenCalled();
    expect(await h.call("/screen", { by: "bot" })).toMatchObject({ ok: true });
    expect(h.container.start).toHaveBeenCalledWith({ enableInternet: false, image: "image", instance: "standard-2" });
    expect(h.container.interceptOutboundHttps).toHaveBeenCalledWith("*", "egress");
    expect(h.container.setInactivityTimeout).toHaveBeenCalledWith(6 * 60_000);
    expect(budget.reserve).toHaveBeenCalledTimes(1);
  });

  it("is not on the Free plan", async () => {
    const h = harness("free");
    expect(await h.call("/start")).toMatchObject({ ok: false, error: "desktop_plan_required" });
    expect(h.container.start).not.toHaveBeenCalled();
    expect(budget.reserve).not.toHaveBeenCalled();
  });

  it("goes by a signed-up person's own plan, not the product organisation's", async () => {
    const paid = harness("free", { plan_tier: "growth", status: "active" });
    expect(await paid.call("/start")).toMatchObject({ ok: true });
    const unpaid = harness("growth", { plan_tier: null, status: null });
    expect(await unpaid.call("/start")).toMatchObject({ error: "desktop_plan_required" });
    const ended = harness("growth", { plan_tier: "growth", status: "cancelled", current_period_end: "2000-01-01" });
    expect(await ended.call("/start")).toMatchObject({ error: "desktop_plan_required" });
  });

  it("calls nothing harmless while it is off or a person has control", async () => {
    const h = harness();
    expect(await h.call("/inspect", { by: "bot", input: { type: "scroll", direction: "down" } })).toMatchObject({ safe: false });
    await h.call("/start");
    await h.call("/control", { control: "take" });
    expect(await h.call("/inspect", { by: "bot", input: { type: "scroll", direction: "down" } })).toMatchObject({ safe: false });
  });

  it("renews its place in the shared capacity list while it runs", async () => {
    vi.useFakeTimers();
    const h = harness();
    await h.call("/start");
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    await h.call("/screen");
    await h.desktop.alarm();
    expect(h.admissions).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    await h.call("/screen");
    await h.desktop.alarm();
    expect(h.admissions).toHaveLength(2);
  });

  it("makes the bot wait while a person has control, and refuses a person who has not taken it", async () => {
    const h = harness();
    await h.call("/start");
    expect(await h.call("/screen", { input: { type: "click", x: 1, y: 1 } })).toMatchObject({ error: "desktop_take_control_first" });
    await h.call("/control", { control: "take" });
    expect(await h.call("/screen", { by: "bot" })).toMatchObject({ error: "desktop_person_has_control" });
    expect(await h.call("/screen", { input: { type: "click", x: 1, y: 1 } })).toMatchObject({ ok: true });
    await h.call("/control", { control: "give" });
    expect(await h.call("/screen", { by: "bot" })).toMatchObject({ ok: true });
    expect(h.sent).toContainEqual({ input: { type: "click", x: 1, y: 1 } });
  });

  it("refuses another Project on the same object", async () => {
    const h = harness();
    await h.call("/start");
    expect(await h.call("/screen", { projectId: "other" })).toMatchObject({ error: "desktop_owner_mismatch" });
  });

  it("turns off after five idle minutes, settles the time used and releases the place", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const h = harness();
    await h.call("/start");
    vi.setSystemTime(Date.now() + 5 * 60_000 + 1);
    await h.desktop.alarm();
    expect(h.container.destroy).toHaveBeenCalled();
    expect(budget.finalize).toHaveBeenCalledWith(expect.anything(), "t", expect.stringContaining("desktop:"), "settle", 2);
    expect(h.store.has("session")).toBe(false);
  });

  it("charges from start to stop only, even when billing has to be retried later", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const h = harness();
    await h.call("/start");
    vi.setSystemTime(Date.now() + 60 * 60_000 / 4);
    budget.finalize.mockRejectedValueOnce(new Error("billing down"));
    expect(await h.call("/stop")).toMatchObject({ ok: false });
    expect(h.container.running).toBe(false);
    vi.setSystemTime(Date.now() + 30 * 60_000);
    await h.desktop.alarm();
    const quarterHour = Math.ceil(executionProfileCreditsPerHour("standard-2") / 4);
    expect(budget.finalize.mock.calls.map(call => (call as unknown[])[4])).toEqual([quarterHour, quarterHour]);
    expect(h.store.has("session")).toBe(false);
  });

  it("enforces the reserved one-hour deadline on host status even when the viewer is still polling", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const h = harness();
    await h.call("/start");
    vi.setSystemTime(Date.now() + 60 * 60_000 + 1);
    expect(await h.call("/status")).toMatchObject({ ok: true, on: false });
    expect(h.container.destroy).toHaveBeenCalledTimes(1);
    expect(budget.finalize).toHaveBeenCalledWith(expect.anything(), "t", expect.stringContaining("desktop:"), "settle",
      Math.ceil(executionProfileCreditsPerHour("standard-2")));
    expect(h.store.has("session")).toBe(false);
  });

  it("fences requests after expiry and retries a failed host destroy before releasing capacity", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const h = harness();
    await h.call("/start");
    h.container.destroy.mockRejectedValueOnce(new Error("container stop uncertain"));
    vi.setSystemTime(Date.now() + 60 * 60_000 + 1);
    expect(await h.call("/screen", { by: "bot" })).toMatchObject({ ok: false, error: "desktop_unavailable" });
    expect(budget.finalize).not.toHaveBeenCalled();
    expect(h.admissions).toHaveLength(1);
    await h.desktop.alarm();
    expect(h.container.destroy).toHaveBeenCalledTimes(2);
    expect(budget.finalize).toHaveBeenCalledTimes(1);
    expect(h.store.has("session")).toBe(false);
  });

  it("charges nothing for a computer that never started", async () => {
    const h = harness();
    h.container.start.mockImplementationOnce(() => { throw new Error("no capacity"); });
    expect(await h.call("/start")).toMatchObject({ ok: false });
    expect(budget.finalize).toHaveBeenCalledWith(expect.anything(), "t", expect.any(String), "release");
  });

  it("holds an hour of credits before starting, and says so when there are not enough", async () => {
    const h = harness();
    budget.reserve.mockRejectedValueOnce(new Error("workflow budget reservation failed (402)"));
    expect(await h.call("/start")).toMatchObject({ ok: false, error: "desktop_no_credits" });
    expect(h.container.start).not.toHaveBeenCalled();
    await h.call("/start");
    expect((budget.reserve.mock.calls.at(-1) as unknown[])[5]).toBe(15);
  });

  it("is wiped by a stop: the next start is a fresh computer from the image, with no snapshot", async () => {
    const h = harness();
    await h.call("/start"); await h.call("/control", { control: "take" }); await h.call("/stop");
    expect(h.container.destroy).toHaveBeenCalledTimes(1);
    expect([...h.store.keys()]).toEqual(["owner"]);
    expect(await h.call("/start")).toMatchObject({ on: true, held_by: null });
    expect(h.container.start).toHaveBeenLastCalledWith({ enableInternet: false, image: "image", instance: "standard-2" });
  });

  it("gives each Project its own computer", async () => {
    const names: string[] = [];
    const env = { PLATFORM_SECRET: SECRET, CLOUD_DESKTOP: { idFromName: (name: string) => { names.push(name); return name; }, get: () => ({ fetch: async () => Response.json({}) }) } };
    for (const scope of [["t", "s", "p1"], ["t", "s", "p2"], ["t2", "s", "p1"]])
      await callCloudDesktop(env as never, "/status", { tenantId: scope[0]!, spaceId: scope[1]!, projectId: scope[2]!, userId: "u", by: "person" });
    expect(new Set(names).size).toBe(3);
  });

  it("refuses a request that is not signed for its tenant", async () => {
    const h = harness();
    const response = await h.desktop.fetch(new Request("http://desktop-do/start", { method: "POST", body: JSON.stringify({ tenantId: "t", spaceId: "s", projectId: "p", userId: "u", by: "bot" }) }));
    expect(response.status).toBe(403);
    expect(h.container.start).not.toHaveBeenCalled();
  });

  it("checks every request, so a redirect or a changed name cannot reach inside", async () => {
    const seen: Array<{ url: string; redirect: RequestRedirect | undefined }> = [];
    let address = "93.184.215.14";
    vi.stubGlobal("fetch", vi.fn(async (input: Request | string, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.url;
      if (url.startsWith("https://cloudflare-dns.com") || url.includes("dns-query"))
        return Response.json({ Status: 0, Answer: url.includes("type=AAAA") ? [] : [{ type: 1, data: address }] });
      seen.push({ url, redirect: init?.redirect });
      return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest" } });
    }));
    const egress = new DesktopEgress({} as never, {} as never);
    const first = await egress.fetch(new Request("https://example.com/"));
    expect(first.status).toBe(302);
    expect((await egress.fetch(new Request(first.headers.get("location")!))).status).toBe(403);
    address = "10.0.0.5";
    expect((await egress.fetch(new Request("https://example.com/again"))).status).toBe(403);
    expect(seen).toEqual([{ url: "https://example.com/", redirect: "manual" }]);
    vi.unstubAllGlobals();
  });

  it("opens public sites only", async () => {
    const resolve = async (host: string) => host === "inside.example.com" ? ["10.0.0.8"] : ["93.184.215.14"];
    expect(await refusedDesktopRequest(new URL("https://example.com/a?b=1"), resolve)).toBeNull();
    for (const url of ["http://127.0.0.1/", "http://169.254.169.254/latest", "https://metadata.google.internal/", "http://[::1]/",
      "https://naelao-router-staging.someone.workers.dev/", "https://inside.example.com/", "https://example.com:8443/", "https://u:p@example.com/"])
      expect(await refusedDesktopRequest(new URL(url), resolve), url).not.toBeNull();
    expect(await refusedDesktopRequest(new URL("https://nowhere.example.com/"), async () => [])).not.toBeNull();
  });

  it("runs the same screen program as a connected computer", async () => {
    const read = (path: string) => readFile(new URL(path, import.meta.url), "utf8");
    expect(await read("../../container/desktop/screen.mjs")).toBe(await read("../../../../packages/bridge/src/screen.mjs"));
  });
});
