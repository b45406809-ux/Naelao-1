import { readFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mintInternalToken, signInternalRequest } from "@naelao/http";
import { EntitlementsChecker } from "@naelao/entitlements";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class { constructor(public ctx: unknown, public env: unknown) {} },
  WorkerEntrypoint: class {},
}));
const budget = vi.hoisted(() => ({ reserve: vi.fn(async () => "r"), finalize: vi.fn(async () => undefined) }));
vi.mock("../workflows/report-infra-usage.js", () => ({ reserveWorkflowBudget: budget.reserve, finalizeWorkflowBudget: budget.finalize }));

import { CloudDesktopDO, type DesktopCall } from "./CloudDesktopDO.js";
import { refusedDesktopRequest } from "./desktop-egress.js";

const SECRET = "test-secret-test-secret-test-secret";

function harness(tier = "growth") {
  vi.spyOn(EntitlementsChecker.prototype, "getTenantTier").mockResolvedValue(tier as never);
  const store = new Map<string, unknown>(), alarms: number[] = [], sent: unknown[] = [];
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
  };
  const ctx = { container, exports: { DesktopEgress: () => "egress" }, storage: {
    get: async (key: string) => structuredClone(store.get(key)),
    put: async (key: string, value: unknown) => void store.set(key, structuredClone(value)),
    delete: async (key: string) => void store.delete(key),
    setAlarm: async (at: number) => void alarms.push(at),
    deleteAlarm: async () => undefined,
  } };
  const env = { PLATFORM_SECRET: SECRET, CLOUD_DESKTOP_ENABLED: "true",
    PLATFORM_DB: { prepare: () => ({ bind: () => ({ first: async () => ({ id: "s" }), all: async () => ({ results: [] }) }) }) },
    CONCURRENCY_DO: { idFromName: (n: string) => n, get: () => ({ fetch: async (request: Request) =>
      Response.json(request.url.endsWith("request") ? { status: "admitted", fencing_token: 1 } : { released: true }) }) } };
  const desktop = new CloudDesktopDO(ctx as never, env as never);
  const call = async (path: string, extra: Partial<DesktopCall> = {}) => {
    const body: DesktopCall = { tenantId: "t", spaceId: "s", projectId: "p", userId: "u", by: "person", ...extra };
    const request = new Request("http://desktop-do" + path, { method: "POST", body: JSON.stringify(body),
      headers: { "x-naelao-tenant-id": body.tenantId, "x-naelao-internal-token": await mintInternalToken(SECRET, body.tenantId) } });
    return (await desktop.fetch(await signInternalRequest(request, SECRET))).json<Record<string, unknown>>();
  };
  return { call, container, desktop, store, sent };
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
    expect(budget.reserve).toHaveBeenCalledTimes(1);
  });

  it("is not on the Free plan", async () => {
    const h = harness("free");
    expect(await h.call("/start")).toMatchObject({ ok: false, error: "desktop_plan_required" });
    expect(h.container.start).not.toHaveBeenCalled();
    expect(budget.reserve).not.toHaveBeenCalled();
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
