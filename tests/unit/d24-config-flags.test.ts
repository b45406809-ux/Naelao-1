import { describe, expect, it } from "vitest";
import { KvConfigStore, getEnvConfig, isFeatureEnabled, requireEnvVars, type ConfigStore } from "@naelao/config";

// D24.M7 config: flag evaluation, KV-backed store, environment defaults and startup validation.

function memoryStore(initial: Record<string, unknown> = {}): ConfigStore {
  const data = new Map<string, unknown>(Object.entries(initial));
  return {
    get: async <T>(key: string) => (data.has(key) ? (data.get(key) as T) : null),
    set: async <T>(key: string, value: T) => { data.set(key, value); },
    delete: async (key: string) => { data.delete(key); },
  };
}

function memoryKv(): KVNamespace {
  const data = new Map<string, string>();
  return {
    get: async (key: string) => data.get(key) ?? null,
    put: async (key: string, value: string) => { data.set(key, value); },
    delete: async (key: string) => { data.delete(key); },
  } as unknown as KVNamespace;
}

describe("config flags and environment (D24-05)", () => {
  it("round-trips values through the KV store under its prefix and parses non-JSON as raw text", async () => {
    const kv = memoryKv();
    const store = new KvConfigStore(kv, "cfg");
    await store.set("flag:x", { enabled: true });
    await expect(store.get("flag:x")).resolves.toEqual({ enabled: true });
    await kv.put("cfg:raw", "plain text");
    await expect(store.get("raw")).resolves.toBe("plain text");
    await store.delete("flag:x");
    await expect(store.get("flag:x")).resolves.toBeNull();
  });

  it("uses the default when a flag is missing and false when it is disabled", async () => {
    await expect(isFeatureEnabled(memoryStore(), "new-ui", "t1")).resolves.toBe(false);
    await expect(isFeatureEnabled(memoryStore(), "new-ui", "t1", true)).resolves.toBe(true);
    const store = memoryStore({ "flag:new-ui": { name: "new-ui", enabled: false } });
    await expect(isFeatureEnabled(store, "new-ui", "t1", true)).resolves.toBe(false);
  });

  it("treats rollout 0 as off for every tenant and 100 as on for every tenant", async () => {
    const off = memoryStore({ "flag:f": { name: "f", enabled: true, rollout_pct: 0 } });
    const on = memoryStore({ "flag:f": { name: "f", enabled: true, rollout_pct: 100 } });
    for (let i = 0; i < 50; i += 1) {
      await expect(isFeatureEnabled(off, "f", `tenant-${i}`)).resolves.toBe(false);
      await expect(isFeatureEnabled(on, "f", `tenant-${i}`)).resolves.toBe(true);
    }
  });

  it("buckets tenants deterministically and roughly in proportion to rollout_pct", async () => {
    const store = memoryStore({ "flag:half": { name: "half", enabled: true, rollout_pct: 50 } });
    let on = 0;
    for (let i = 0; i < 1_000; i += 1) {
      const first = await isFeatureEnabled(store, "half", `tenant-${i}`);
      const again = await isFeatureEnabled(store, "half", `tenant-${i}`);
      expect(again).toBe(first);
      if (first) on += 1;
    }
    expect(on).toBeGreaterThan(400);
    expect(on).toBeLessThan(600);
  });

  it("maps production to warn-level logs and development to debug", () => {
    expect(getEnvConfig({ ENVIRONMENT: "production" })).toMatchObject({ environment: "production", logLevel: "warn" });
    expect(getEnvConfig({})).toMatchObject({ environment: "development", logLevel: "debug" });
  });

  it("rejects an unknown ENVIRONMENT value instead of treating it as a non-production name", () => {
    expect(() => getEnvConfig({ ENVIRONMENT: "prod" })).toThrow();
    expect(() => getEnvConfig({ ENVIRONMENT: "Production" })).toThrow();
    expect(getEnvConfig({ ENVIRONMENT: "test" })).toMatchObject({ environment: "test", logLevel: "debug" });
  });

  it("names every missing required variable and counts empty strings as missing", () => {
    expect(() => requireEnvVars({ A: "1", B: "" }, ["A", "B", "C"])).toThrow("B, C");
    expect(() => requireEnvVars({ A: "1" }, ["A"])).not.toThrow();
  });
});
