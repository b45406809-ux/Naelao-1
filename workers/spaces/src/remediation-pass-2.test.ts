import { PROJECT_TEMPLATES } from "@naelao/agent-sdk";
import { describe, expect, it, vi } from "vitest";
import { GADGET_STORAGE_LIMIT_BYTES, MicroAppDO, TIER_ONE_IDLE_TTL_MS, TIER_ONE_STORAGE_LIMIT_BYTES, gadgetStorageKey } from "./do/MicroAppDO.js";
import { SpaceDO } from "./do/SpaceDO.js";

const cursor = (rows: unknown[] = []) => ({
  toArray: () => rows,
  one: () => rows[0],
  raw: function* () { for (const row of rows) yield row; },
  [Symbol.iterator]: function* () { for (const row of rows) yield row; },
});

describe("project template stamping", () => {
  it("does not ship hard-coded domain project presets in the kernel", async () => {
    const writes: string[] = [];
    const r2 = { put: vi.fn(async () => undefined), delete: vi.fn(async () => undefined) };
    const ctx = { storage: { get: async () => undefined, sql: { exec(query: string) { writes.push(query); return cursor(); } }, transactionSync: (fn: () => unknown) => fn() } };
    const instance = new SpaceDO(ctx as never, { PLATFORM_SECRET: "secret", SCRIPTS_R2: r2 as never });
    (instance as unknown as { initialized: boolean }).initialized = true;

    expect(PROJECT_TEMPLATES).toEqual({});
    await expect(instance.stampProjectTemplate("space_102", "tpl_proj_contract_redliner"))
      .rejects.toThrow("unknown_project_template:tpl_proj_contract_redliner");
    expect(writes).toEqual([]);
    expect(r2.put).not.toHaveBeenCalled();
    expect(r2.delete).not.toHaveBeenCalled();
  });
});

describe("three-tier gadget lifecycle", () => {
  function tierOneHarness(pageCount = 1) {
    const metadata = new Map<string, string>();
    const data = new Map<string, string>();
    const setAlarm = vi.fn(async () => undefined);
    const deleteAll = vi.fn(async () => { metadata.clear(); data.clear(); });
    const put = vi.fn(async () => undefined);
    const sql = { databaseSize: pageCount * 4096, exec(query: string, ...params: unknown[]) {
      // Cloudflare refuses these pragmas, so the code must not ask for them.
      if (query.startsWith("PRAGMA page_")) throw new Error("not authorized: SQLITE_AUTH");
      if (query.includes("SELECT value FROM gadget_metadata WHERE key = ?")) {
        const value = metadata.get(String(params[0])); return cursor(value === undefined ? [] : [{ value }]);
      }
      if (query.includes("SELECT value FROM gadget_metadata WHERE key = 'app_id'")) {
        const value = metadata.get("app_id"); return cursor(value === undefined ? [] : [{ value }]);
      }
      if (query.includes("SELECT value FROM gadget_metadata WHERE key = 'html'")) {
        const value = metadata.get("html"); return cursor(value === undefined ? [] : [{ value }]);
      }
      if (query.startsWith("INSERT OR REPLACE INTO gadget_metadata(key,value) VALUES ('app_id'")) {
        metadata.set("app_id", String(params[0])); metadata.set("scope", String(params[1]));
        metadata.set("gadget_tier", String(params[2])); metadata.set("html", String(params[3])); metadata.set("html_sha256", String(params[4]));
      }
      if (query.startsWith("INSERT OR REPLACE INTO gadget_metadata(key,value) VALUES('user_id'")) metadata.set("user_id", String(params[0]));
      if (query.startsWith("INSERT INTO gadget_data")) data.set(String(params[0]), String(params[1]));
      return cursor();
    } };
    const storage = { sql, setAlarm, deleteAlarm: vi.fn(async () => undefined), deleteAll, put };
    return { instance: new MicroAppDO({ storage } as never, { PLATFORM_SECRET: "secret" }), metadata, data, setAlarm, deleteAll, put };
  }

  it("refuses to store data for an app that was never installed", async () => {
    const harness = tierOneHarness();
    const response = await harness.instance.fetch(new Request("https://app/api/data", { method: "POST", body: JSON.stringify({ key: "x", value: "record" }) }));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "app_not_installed" });
    expect(harness.data.size).toBe(0);
  });

  it("sets a rolling 14-day alarm and rejects writes beyond the 25MB SQLite cap", async () => {
    const nearLimitPages = Math.ceil(TIER_ONE_STORAGE_LIMIT_BYTES / 4096);
    const harness = tierOneHarness(nearLimitPages);
    const before = Date.now();
    const initialized = await harness.instance.fetch(new Request("https://app/initialize", { method: "POST", body: JSON.stringify({ appId: "notes", scope: "USER_PRIVATE", gadgetTier: 1, userId: "user-a" }) }));
    expect(initialized.status).toBe(201);
    expect(Number(harness.setAlarm.mock.calls[0]?.[0])).toBeGreaterThanOrEqual(before + TIER_ONE_IDLE_TTL_MS);
    const response = await harness.instance.fetch(new Request("https://app/api/data", { method: "POST", body: JSON.stringify({ key: "x", value: "value" }) }));
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: "storage_limit_exceeded", limitBytes: TIER_ONE_STORAGE_LIMIT_BYTES });
  });

  it("reports measured SQLite allocation and avoids fabricating a dollar estimate", async () => {
    const harness = tierOneHarness(1024);
    harness.metadata.set("app_id", "notes");
    harness.metadata.set("gadget_tier", "1");
    const response = await harness.instance.fetch(new Request("https://app/api/storage"));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      appId: "notes",
      tier: 1,
      allocatedBytes: 1024 * 4096,
      limitBytes: TIER_ONE_STORAGE_LIMIT_BYTES,
      utilizationPercent: 16,
      measurement: "sqlite_page_count_times_page_size",
      monthlyCostEstimateUsd: null,
    });
  });

  it("reports and enforces the larger tier-specific ceilings on shared gadgets", async () => {
    const capPages = Math.ceil(GADGET_STORAGE_LIMIT_BYTES[3] / 4096);
    const harness = tierOneHarness(capPages);
    harness.metadata.set("app_id", "directory");
    harness.metadata.set("gadget_tier", "3");
    const usage = await harness.instance.fetch(new Request("https://app/api/storage"));
    expect(await usage.json()).toMatchObject({ tier: 3, limitBytes: GADGET_STORAGE_LIMIT_BYTES[3] });
    const response = await harness.instance.fetch(new Request("https://app/api/data", {
      method: "POST", body: JSON.stringify({ key: "new", value: "record" }),
    }));
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: "storage_limit_exceeded", tier: 3, limitBytes: GADGET_STORAGE_LIMIT_BYTES[3] });
  });

  it("keeps gadget canvases script-isolated and preserves immutable actor scope", async () => {
    const harness = tierOneHarness();
    const initialize = (scope: "USER_PRIVATE" | "SPACE_WIDE", gadgetTier: 1 | 3) => harness.instance.fetch(new Request("https://app/initialize", {
      method: "POST", body: JSON.stringify({ appId: "notes", scope, gadgetTier, ...(scope === "USER_PRIVATE" ? { userId: "user-a" } : {}), html: "<main>safe</main>" }),
    }));
    expect((await initialize("USER_PRIVATE", 1)).status).toBe(201);
    const page = await harness.instance.fetch(new Request("https://app/app"));
    expect(page.headers.get("content-security-policy")).toContain("script-src 'self'");
    expect(page.headers.get("content-security-policy")?.split(";").find(part => part.trim().startsWith("script-src"))).not.toContain("unsafe-inline");
    expect(page.headers.get("cache-control")).toBe("private, no-store");
    expect((await initialize("SPACE_WIDE", 3)).status).toBe(409);
  });

  it("wipes Tier 1 storage and marks the actor deleted when its alarm fires", async () => {
    const harness = tierOneHarness();
    harness.metadata.set("gadget_tier", "1"); harness.data.set("private", "data");
    await harness.instance.alarm();
    expect(harness.deleteAll).toHaveBeenCalledOnce();
    expect(harness.put).toHaveBeenCalledWith("deleted", true);
  });
});

describe("cross-project SPACE_WIDE state", () => {
  it("mounts one actor for sibling projects and exposes writes immediately", () => {
    const stateByActor = new Map<string, Map<string, string>>();
    const mount = (projectId: string) => {
      const actor = gadgetStorageKey({ appId: "crm_directory", scope: "SPACE_WIDE", spaceId: "space_102", projectId });
      let state = stateByActor.get(actor); if (!state) { state = new Map(); stateByActor.set(actor, state); }
      return state;
    };
    const projectA = mount("project_a");
    const projectB = mount("project_b");
    projectA.set("lead_1", "Acme");
    expect(projectB).toBe(projectA);
    expect(projectB.get("lead_1")).toBe("Acme");
    expect(stateByActor.size).toBe(1);
  });
});
