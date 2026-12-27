import { describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { ConcurrencyDO } from "./ConcurrencyDO.js";
import { containerRuntimeResourceKey, containerWorkerConcurrency, resolveContainerCapabilities, type InstalledContainer } from "../script-engine/container-policy.js";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";

function harness() {
  const locks = new Map<string, { holder_id: string; acquired_at: number; expires_at: number; fencing_token: number }>();
  const fences = new Map<string, number>();
  const pacers = new Map<string, number>();
  const holds = new Map<string, { holder_id: string; acquired_at: number; expires_at: number; confirmed: number }>();
  const nodeLeases = new Map<string, { resource_key: string; node_id: string; holder_type: "HUMAN" | "AGENT"; holder_id: string; acquired_at: number; expires_at: number }>();
  const durable = new Map<string, unknown>();
  let alarm: number | null = null;
  const sql = {
    exec(query: string, ...args: unknown[]) {
      if (query.includes("DELETE FROM locks WHERE key = ? AND expires_at")) {
        const row = locks.get(String(args[0]));
        if (row && row.expires_at <= Number(args[1])) locks.delete(String(args[0]));
      } else if (query.includes("UPDATE locks SET expires_at=? WHERE key=? AND holder_id=? AND fencing_token=? AND expires_at>?")) {
        const row = locks.get(String(args[1]));
        const changed = Boolean(row && row.holder_id === args[2] && row.fencing_token === args[3] && row.expires_at > Number(args[4]));
        if (changed) row!.expires_at = Number(args[0]);
        return { rowsWritten: changed ? 1 : 0, toArray: () => [] };
      } else if (query.includes("DELETE FROM locks WHERE key = ? AND holder_id = ? AND fencing_token = ?")) {
        const row = locks.get(String(args[0]));
        if (row?.holder_id === args[1] && row.fencing_token === args[2]) locks.delete(String(args[0]));
      } else if (query.includes("DELETE FROM locks WHERE key = ? AND holder_id")) {
        const row = locks.get(String(args[0]));
        if (row?.holder_id === args[1]) locks.delete(String(args[0]));
      } else if (query.includes("DELETE FROM locks WHERE key = ?")) locks.delete(String(args[0]));
      else if (query.includes("DELETE FROM locks WHERE expires_at")) {
        for (const [key, row] of locks) if (row.expires_at <= Number(args[0])) locks.delete(key);
      } else if (query.includes("INSERT INTO lock_fences")) {
        fences.set(String(args[0]), Number(args[1]));
      } else if (query.includes("INSERT INTO locks")) {
        locks.set(String(args[0]), { holder_id: String(args[1]), acquired_at: Number(args[2]), expires_at: Number(args[3]), fencing_token: Number(args[4]) });
      } else if (query.includes("INSERT INTO outbound_pacers")) {
        pacers.set(String(args[0]), Number(args[1]));
      } else if (query.includes("DELETE FROM appointment_slot_holds WHERE confirmed=0 AND expires_at")) {
        for (const [key, row] of holds) if (!row.confirmed && row.expires_at <= Number(args[0])) holds.delete(key);
      } else if (query.includes("INSERT INTO appointment_slot_holds")) {
        holds.set(String(args[0]), { holder_id: String(args[1]), acquired_at: Number(args[2]), expires_at: Number(args[3]), confirmed: 0 });
      } else if (query.includes("UPDATE appointment_slot_holds SET confirmed=1")) {
        const row = holds.get(String(args[0]));
        if (row?.holder_id === args[1] && !row.confirmed && row.expires_at > Number(args[2])) row.confirmed = 1;
        return { rowsWritten: row?.confirmed ? 1 : 0, toArray: () => [] };
      } else if (query.includes("DELETE FROM appointment_slot_holds WHERE slot_key")) {
        const row = holds.get(String(args[0]));
        if (row?.holder_id === args[1] && !row.confirmed) holds.delete(String(args[0]));
      } else if (query.includes("DELETE FROM node_leases WHERE expires_at")) {
        for (const [key, row] of nodeLeases) if (row.expires_at <= Number(args[0])) nodeLeases.delete(key);
      } else if (query.includes("INSERT INTO node_leases")) {
        const key = `${args[0]}:${args[1]}`;
        nodeLeases.set(key, { resource_key: String(args[0]), node_id: String(args[1]), holder_type: args[2] as "HUMAN" | "AGENT", holder_id: String(args[3]), acquired_at: Number(args[4]), expires_at: Number(args[5]) });
      } else if (query.includes("UPDATE node_leases SET expires_at")) {
        const key = `${args[1]}:${args[2]}`; const row = nodeLeases.get(key);
        const changed = Boolean(row?.holder_type === args[3] && row.holder_id === args[4] && row.expires_at > Number(args[5]));
        if (changed) row!.expires_at = Number(args[0]);
        return { rowsWritten: changed ? 1 : 0, toArray: () => [] };
      } else if (query.includes("DELETE FROM node_leases WHERE resource_key")) {
        const key = `${args[0]}:${args[1]}`; const row = nodeLeases.get(key);
        if (row?.holder_type === args[2] && row.holder_id === args[3]) nodeLeases.delete(key);
        return { rowsWritten: row?.holder_type === args[2] && row.holder_id === args[3] ? 1 : 0, toArray: () => [] };
      }
      const toArray = () => {
        if (query.includes("SELECT holder_type,holder_id,expires_at FROM node_leases")) {
          const row = nodeLeases.get(`${args[0]}:${args[1]}`); return row ? [row] : [];
        }
        if (query.includes("SELECT holder_id, expires_at, fencing_token FROM locks")) {
          const row = locks.get(String(args[0])); return row ? [row] : [];
        }
        if (query.includes("SELECT holder_id,fencing_token FROM locks")) {
          const row = locks.get(String(args[0])); return row ? [row] : [];
        }
        if (query.includes("SELECT fencing_token FROM lock_fences")) {
          const fencing_token = fences.get(String(args[0])); return fencing_token === undefined ? [] : [{ fencing_token }];
        }
        if (query.includes("SELECT holder_id, expires_at FROM locks")) {
          const row = locks.get(String(args[0])); return row ? [row] : [];
        }
        if (query.includes("SELECT holder_id FROM locks")) {
          const row = locks.get(String(args[0])); return row ? [row] : [];
        }
        if (query.includes("MIN(expires_at)")) {
          const expiries = [
            ...[...locks.values()].map((x) => x.expires_at),
            ...[...holds.values()].filter((x) => !x.confirmed).map((x) => x.expires_at),
            ...[...nodeLeases.values()].map((x) => x.expires_at),
          ];
          return [{ expires_at: expiries.length ? Math.min(...expiries) : null }];
        }
        if (query.includes("SELECT next_release_at")) {
          const next_release_at = pacers.get(String(args[0]));
          return next_release_at === undefined ? [] : [{ next_release_at }];
        }
        if (query.includes("SELECT holder_id,expires_at,confirmed FROM appointment_slot_holds")) {
          const row = holds.get(String(args[0])); return row ? [row] : [];
        }
        return [];
      };
      return { toArray };
    },
  };
  const ctx = { storage: { sql, transaction: async <T>(fn: (tx: { get: <V>(key: string) => Promise<V | undefined>; put: (key: string, value: unknown) => Promise<void> }) => Promise<T>) => fn({ get: async <V>(key: string) => durable.get(key) as V | undefined, put: async (key, value) => { durable.set(key, structuredClone(value)); } }), getAlarm: async () => alarm, setAlarm: async (value: number) => { alarm = value; }, deleteAlarm: async () => { alarm = null; } } };
  return { instance: new ConcurrencyDO(ctx as never, { PLATFORM_SECRET: "resource-queue-test-secret" }), restart: () => new ConcurrencyDO(ctx as never, { PLATFORM_SECRET: "resource-queue-test-secret" }), locks, holds, nodeLeases, pacers, getAlarm: () => alarm };
}

describe("ConcurrencyDO file mutexes", () => {
  it("grants one holder, reports contention, and expires it through the alarm", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const h = harness();
    const acquire = (holderId: string) => h.instance.fetch(new Request("http://do/locks/acquire", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: "src/a.ts", holderId }),
    })).then((r) => r.json<Record<string, unknown>>());

    expect(await acquire("agent-a")).toMatchObject({ acquired: true, ttlMs: 30_000 });
    expect(await acquire("agent-b")).toMatchObject({ acquired: false, heldBy: "agent-a", remainingMs: 30_000 });
    expect(h.getAlarm()).toBe(Date.now() + 30_000);
    vi.advanceTimersByTime(30_000);
    await h.instance.alarm();
    expect(h.locks.size).toBe(0);
    expect(await acquire("agent-b")).toMatchObject({ acquired: true, holderId: "agent-b" });
    vi.useRealTimers();
  });

  it("requires the current fencing token when releasing a renewed lease", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const h = harness();
    const send = (path: string, body: Record<string, unknown>) => h.instance.fetch(new Request(`http://do/locks/${path}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }));
    const first = await (await send("acquire", { key: "row", holderId: "run" })).json<{ fencingToken: number }>();
    vi.advanceTimersByTime(30_001);
    const second = await (await send("acquire", { key: "row", holderId: "run" })).json<{ fencingToken: number }>();
    expect(second.fencingToken).toBeGreaterThan(first.fencingToken);
    expect(await (await send("release", { key: "row", holderId: "run", fencingToken: first.fencingToken })).json()).toMatchObject({ released: false });
    expect(h.locks.get("row")?.fencing_token).toBe(second.fencingToken);
    expect(await (await send("release", { key: "row", holderId: "run", fencingToken: second.fencingToken })).json()).toMatchObject({ released: true });
    expect(h.locks.has("row")).toBe(false);
    vi.useRealTimers();
  });

  it("bounds and renews the project migration barrier lease separately from file locks", async () => {
    const h = harness();
    const send = (path: string, body: Record<string, unknown>) => h.instance.fetch(new Request(`http://do/locks/${path}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }));
    const barrier = await (await send("acquire", { key: "lock:space:project:workspace-migration-barrier", holderId: "migration", ttlMs: 60 * 60_000 })).json<Record<string, unknown>>();
    expect(barrier).toMatchObject({ acquired: true, ttlMs: 10 * 60_000 });
    const ordinary = await (await send("acquire", { key: "lock:space:project:file:a", holderId: "writer", ttlMs: 60 * 60_000 })).json<Record<string, unknown>>();
    expect(ordinary).toMatchObject({ acquired: true, ttlMs: 30_000 });
    const renewed = await (await send("renew", { key: "lock:space:project:workspace-migration-barrier", holderId: "migration", fencingToken: barrier.fencingToken, ttlMs: 60 * 60_000 })).json<Record<string, unknown>>();
    expect(renewed).toMatchObject({ renewed: true, ttlMs: 10 * 60_000, fencingToken: barrier.fencingToken });
  });

  it("rejects malformed lock identities and TTLs before touching the lease table", async () => {
    const h = harness();
    const send = (path: string, body: string) => h.instance.fetch(new Request(`http://do/locks/${path}`, {
      method: "POST", headers: { "content-type": "application/json" }, body,
    }));
    expect((await send("acquire", "null")).status).toBe(400);
    expect((await send("acquire", JSON.stringify({ key: "row", holderId: "run", ttlMs: "30000" }))).status).toBe(400);
    expect((await send("acquire", JSON.stringify({ key: "row", holderId: "run", ttlMs: 1e100 }))).status).toBe(400);
    expect((await send("renew", "null")).status).toBe(400);
    expect((await send("release", JSON.stringify({ key: "row", holderId: "run" }))).status).toBe(400);
    expect(h.locks.size).toBe(0);
  });

  it("does not expose an unfenced force-release operation", async () => {
    const h = harness();
    const acquire = await h.instance.fetch(new Request("http://do/locks/acquire", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "protected", holderId: "owner" }),
    }));
    expect(acquire.status).toBe(200);
    const force = await h.instance.fetch(new Request("http://do/locks/force-release", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "protected" }),
    }));
    expect(force.status).toBe(404);
    expect(h.locks.get("protected")?.holder_id).toBe("owner");
  });
});

describe("ConcurrencyDO shared resource queue", () => {
  it("selects authorized runtimes, lets distinct containers overlap, and serializes workers on one container", async () => {
    const h = harness();
    const owner = { tenantId: "tenant", spaceId: "space", projectId: "project", userId: "owner" };
    const install = (installationId: string, binary: string): InstalledContainer => ({
      ...owner, installationId, extensionId: `ext_${binary}`, scope: "PROJECT_SHARED",
      contract: { schemaVersion: "1.0", kind: "container", id: `runtime_${binary}`, version: "1.0.0",
        permissions: [{ scope: "PROJECT_SHARED", actions: ["execute"], resource: "container" }], capabilityRequirements: [], lifecycle: {},
        image: "registry.example/runtime@sha256:" + "a".repeat(64), resources: { memoryMb: 1024, cpuCores: 0.25, timeoutSeconds: 30 },
        exportedBinaries: [binary], networkPolicy: "none" },
    });
    const ocr = install("install-ocr", "ocr");
    const browser = install("install-browser", "browser");
    const selectedOcr = resolveContainerCapabilities(["ocr"], [ocr, browser], owner);
    const selectedBrowser = resolveContainerCapabilities(["browser"], [ocr, browser], owner);
    expect(selectedOcr?.installationId).toBe("install-ocr");
    expect(selectedBrowser?.installationId).toBe("install-browser");
    const ocrResource = await containerRuntimeResourceKey(selectedOcr!, owner.userId);
    const browserResource = await containerRuntimeResourceKey(selectedBrowser!, owner.userId);
    expect(ocrResource).not.toBe(browserResource);

    const request = async (resource: string, holder: string, capacity = 1, instance = h.instance) => {
      const response = await instance.fetch(new Request("http://do/resource-queue/request", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ resource, holder, capacity }),
      }));
      return response.json<{ acquired?: boolean; token?: number; active?: number; position?: number }>();
    };
    const release = async (resource: string, holder: string, token: number) => h.instance.fetch(new Request("http://do/resource-queue/release", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ resource, holder, token }),
    }));
    const firstOcr = await request(ocrResource, "worker-ocr-a");
    expect(firstOcr.acquired).toBe(true);
    expect(await request(ocrResource, "worker-ocr-b")).toMatchObject({ acquired: false, active: 1, position: 1 });
    const browserLease = await request(browserResource, "worker-browser");
    expect(browserLease.acquired).toBe(true); // a distinct installed container does not queue behind OCR

    // A DO eviction/reconstruction must preserve the queue lease and prevent duplicate use.
    const resumed = await request(ocrResource, "worker-ocr-c", 1, h.restart());
    expect(resumed).toMatchObject({ acquired: false, active: 1, position: 2 });
    await release(ocrResource, "worker-ocr-a", firstOcr.token!);
    expect(await request(ocrResource, "worker-ocr-b")).toMatchObject({ acquired: true });
  });

  it("grants intra-installation parallelism only for declared isolated worker branches", async () => {
    const h = harness();
    const owner = { tenantId: "tenant", spaceId: "space", projectId: "project", userId: "owner" };
    const item: InstalledContainer = { ...owner, installationId: "parallel-install", extensionId: "ext_parallel", scope: "PROJECT_SHARED",
      contract: { schemaVersion: "1.0", kind: "container", id: "parallel", version: "1.0.0", permissions: [{ scope: "PROJECT_SHARED", actions: ["execute"], resource: "container" }], capabilityRequirements: [], lifecycle: {},
        image: "registry.example/runtime@sha256:" + "a".repeat(64), resources: { memoryMb: 1024, cpuCores: 0.25, timeoutSeconds: 30 }, exportedBinaries: ["ocr"], networkPolicy: "none",
        parallelExecution: { isolation: "worker_branch", maxConcurrentWorkers: 3 } },
    };
    const key = await containerRuntimeResourceKey(item, owner.userId);
    const capacity = containerWorkerConcurrency(item, true);
    expect(capacity).toBe(3);
    expect(containerWorkerConcurrency(item, false)).toBe(1);
    const request = (holder: string, slots: number) => h.instance.fetch(new Request("http://do/resource-queue/request", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ resource: key, holder, capacity: slots }),
    })).then(response => response.json<{ acquired?: boolean; active?: number; capacity?: number }>());
    expect(await request("branch-a", capacity)).toMatchObject({ acquired: true });
    expect(await request("branch-b", capacity)).toMatchObject({ acquired: true });
    expect(await request("branch-c", capacity)).toMatchObject({ acquired: true });
    expect(await request("branch-d", capacity)).toMatchObject({ acquired: false, active: 3, capacity: 3 });
  });

  it("grants FIFO order, renews leases, and removes cancelled waiters", async () => {
    const h = harness();
    const call = async (action: string, holder: string, token?: number) => {
      const response = await h.instance.fetch(new Request(`http://do/resource-queue/${action}`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ resource: "space/project/container", holder, ...(token === undefined ? {} : { token }) }),
      }));
      return response.json<Record<string, unknown>>();
    };
    const first = await call("request", "worker-a");
    expect(first).toMatchObject({ acquired: true });
    const token = first.token as number;
    expect(await call("request", "worker-b")).toMatchObject({ acquired: false, position: 1 });
    expect(await call("request", "worker-c")).toMatchObject({ acquired: false, position: 2 });
    expect(await call("cancel", "worker-b")).toMatchObject({ cancelled: true });
    expect(await call("renew", "worker-a", token)).toMatchObject({ renewed: true });
    expect(await call("release", "worker-a", token)).toMatchObject({ released: true });
    expect(await call("request", "worker-c")).toMatchObject({ acquired: true });
  });

  it("honors a host-supplied bounded capacity while keeping independent fencing leases", async () => {
    const h = harness();
    const call = async (action: string, holder: string, token?: number, capacity = 2) => {
      const response = await h.instance.fetch(new Request(`http://do/resource-queue/${action}`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ resource: "runtime/project/isolated", holder, capacity, ...(token === undefined ? {} : { token }) }),
      }));
      return response.json<Record<string, unknown>>();
    };
    const a = await call("request", "worker-a");
    const b = await call("request", "worker-b");
    expect(a).toMatchObject({ acquired: true });
    expect(b).toMatchObject({ acquired: true });
    expect(b.token).not.toBe(a.token);
    expect(await call("request", "worker-c")).toMatchObject({ acquired: false, active: 2, capacity: 2 });
    expect(await call("release", "worker-a", a.token as number)).toMatchObject({ released: true });
    expect(await call("request", "worker-c")).toMatchObject({ acquired: true });
    await expect(call("request", "worker-d", undefined, 26)).resolves.toMatchObject({ error_code: "bad_request" });
    const planCapacity = await h.instance.fetch(new Request("http://do/resource-queue/request", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ resource: "space/worker-execution", holder: "plan-worker", capacity: 25 }),
    }));
    expect(planCapacity.status).toBe(200);
    expect(await planCapacity.json()).toMatchObject({ acquired: true });
  });

  it("takes back a dead worker's concurrency slot, but never an exclusive resource", async () => {
    vi.useFakeTimers();
    try {
      const h = harness();
      const request = async (resource: string, holder: string, reclaim_expired: boolean) => (await h.instance.fetch(new Request("http://do/resource-queue/request", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ resource, holder, capacity: 1, reclaim_expired }),
      }))).json<Record<string, unknown>>();
      expect(await request("slot", "dead", true)).toMatchObject({ acquired: true });
      expect(await request("file", "dead", false)).toMatchObject({ acquired: true });
      vi.advanceTimersByTime(45_000);
      // Expired but inside the grace period: the next worker waits rather than failing.
      expect(await request("slot", "next", true)).toMatchObject({ acquired: false, reconciliation_required: false });
      vi.advanceTimersByTime(60_000);
      expect(await request("slot", "next", true)).toMatchObject({ acquired: true });
      expect(await request("file", "next", false)).toMatchObject({ acquired: false, reconciliation_required: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases a stranded execution lease only with a valid host reconciliation proof", async () => {
    const h = harness();
    const digest = async (value: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))].map(byte => byte.toString(16).padStart(2, "0")).join("");
    const tenantId = "tenant-a", spaceId = "space-a", workerId = "goal-a:task-a";
    const resource = `worker-resource:${await digest(`${tenantId}:${spaceId}:_:worker.execution`)}`;
    const holder = await digest(`${tenantId}:${spaceId}:${workerId}`);
    const requestLease = async (worker: string) => {
      const response = await h.instance.fetch(new Request("http://do/resource-queue/request", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ resource, holder: worker, capacity: 1 }),
      }));
      return response.json<Record<string, unknown>>();
    };
    expect(await requestLease(holder)).toMatchObject({ acquired: true });

    const claims = { tenantId, spaceId, workerId, dispatchId: "dispatch:goal-a:task-a:1", resource, holder, reason: "dispatch_not_started", issuedAt: Date.now() };
    const sign = async (value: typeof claims) => {
      const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("resource-queue-test-secret"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      return [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(JSON.stringify(value))))].map(byte => byte.toString(16).padStart(2, "0")).join("");
    };
    const reconcile = (signature: string) => h.instance.fetch(new Request("http://do/resource-queue/reconcile", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ claims, signature }),
    }));
    expect((await reconcile("0".repeat(64))).status).toBe(403);
    expect(await requestLease(holder)).toMatchObject({ acquired: true });

    const response = await reconcile(await sign(claims));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ reconciled: true });
    expect(await requestLease(holder)).toMatchObject({ acquired: true });
    expect(await reconcile(await sign(claims)).then(value => value.json())).toMatchObject({ reconciled: false, reason: "proof_replayed" });
    expect(await requestLease("worker-next")).toMatchObject({ acquired: false, active: 1 });
  });

  it("keeps a busy shared runtime within capacity under a burst of queued workers", async () => {
    const h = harness();
    const request = async (holder: string) => {
      const response = await h.instance.fetch(new Request("http://do/resource-queue/request", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ resource: "space/runtime-burst", holder, capacity: 3 }),
      }));
      return response.json<{ acquired?: boolean; token?: number; active?: number; position?: number; capacity?: number }>();
    };
    const release = (holder: string, token: number) => h.instance.fetch(new Request("http://do/resource-queue/release", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ resource: "space/runtime-burst", holder, token }),
    }));
    const active: Array<{ holder: string; token: number }> = [];
    for (let i = 0; i < 3; i++) {
      const holder = `worker-${i}`;
      const result = await request(holder);
      expect(result.acquired).toBe(true);
      if (typeof result.token !== "number") throw new Error("runtime queue did not return its lease token");
      active.push({ holder, token: result.token });
    }
    for (let i = 3; i < 33; i++) expect(await request(`worker-${i}`)).toMatchObject({ acquired: false });
    expect(await request("worker-overflow")).toMatchObject({ acquired: false, active: 3, capacity: 3 });
    for (let i = 3; i < 33; i++) {
      const previous = active.shift();
      if (!previous) throw new Error("expected an active runtime lease");
      expect((await release(previous.holder, previous.token)).status).toBe(200);
      const nextHolder = `worker-${i}`;
      const next = await request(nextHolder);
      expect(next).toMatchObject({ acquired: true });
      if (typeof next.token !== "number") throw new Error("runtime queue did not return its lease token");
      active.push({ holder: nextHolder, token: next.token });
      expect(await request("worker-overflow")).toMatchObject({ acquired: false, active: 3, capacity: 3 });
    }
  });
});

describe("ConcurrencyDO appointment slot holds", () => {
  it("exclusively holds a slot for exactly 15 seconds and then auto-expires", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const h = harness();
    const acquire = (holderId: string) => h.instance.acquireSlotHold({ slotKey: "cal:2026-01-02T10:00:00Z", holderId }).then((r) => r.json<Record<string, unknown>>());
    expect(await acquire("caller-a")).toMatchObject({ success: true, ttlMs: 15_000 });
    expect(h.getAlarm()).toBe(Date.now() + 15_000);
    expect(await acquire("caller-b")).toMatchObject({ success: false, reason: "SLOT_TENTATIVELY_HELD", remainingSeconds: 15 });
    vi.advanceTimersByTime(5_000);
    expect(await acquire("caller-a")).toMatchObject({ success: true, remainingSeconds: 10 });
    expect(h.getAlarm()).toBe(Date.now() + 10_000);
    vi.advanceTimersByTime(10_000);
    await h.instance.alarm();
    expect(h.holds.size).toBe(0);
    expect(h.getAlarm()).toBeNull();
    expect(await acquire("caller-b")).toMatchObject({ success: true, holderId: "caller-b" });
    vi.useRealTimers();
  });
});

describe("ConcurrencyDO node leases", () => {
  it("serializes node edits, lets a human preempt an agent, and requires exact owner to renew/release", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const h = harness();
    const send = (path: string, body: Record<string, unknown>) => h.instance.fetch(new Request(`http://do/node-leases/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    const agent = { resourceKey: "space:s:project:p", nodeId: "clause-8", holderId: "agent-1", holderType: "AGENT" };
    const human = { ...agent, holderId: "user-1", holderType: "HUMAN" };
    expect(await (await send("claim", agent)).json()).toMatchObject({ acquired: true, ttlMs: 15_000 });
    expect((await send("claim", { ...agent, holderId: "agent-2" })).status).toBe(409);
    expect(await (await send("claim", human)).json()).toMatchObject({ acquired: true, holderType: "HUMAN" });
    expect((await send("renew", agent)).status).toBe(409);
    expect(await (await send("release", agent)).json()).toMatchObject({ released: false });
    expect(await (await send("release", human)).json()).toMatchObject({ released: true });
    vi.useRealTimers();
  });

  it("expires abandoned node leases after the fixed heartbeat window", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const h = harness();
    const request = () => h.instance.fetch(new Request("http://do/node-leases/claim", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ resourceKey: "space:s", nodeId: "row-1", holderId: "user", holderType: "HUMAN" }) }));
    expect((await request()).status).toBe(200);
    vi.advanceTimersByTime(15_000); await h.instance.alarm();
    expect(h.nodeLeases.size).toBe(0);
    vi.useRealTimers();
  });
});

describe("ConcurrencyDO slot admission bounds", () => {
  it("queues scoped container admissions, skips full tenants and fences release", async () => {
    const storage = Object.assign(createDOStorage(), { getAlarm: async () => null, setAlarm: async () => {}, deleteAlarm: async () => {} });
    const secret = "compute-admission-test-secret";
    const object = new ConcurrencyDO({ storage } as never, { PLATFORM_SECRET: secret });
    const send = async (action: "request" | "release", tenant: string, holder: string, token?: number) => {
      const body = { tenant_id: tenant, holder_id: holder, space_id: tenant + "-space", project_id: "project-a",
        actor_id: "owner-" + tenant, execution_id: "exec-" + holder,
        ...(action === "request" ? { global_limit: 2, tenant_limit: 1, ttl_ms: 60_000 } : { fencing_token: token }) };
      return object.fetch(new Request("http://do/compute-admission/" + action, { method: "POST",
        headers: { "content-type": "application/json", "x-naelao-internal-token": await mintInternalToken(secret, tenant) },
        body: JSON.stringify(body) }));
    };
    const first = await (await send("request", "tenant-a", "a1")).json() as { status: string; fencing_token: number };
    expect(first.status).toBe("admitted");
    const sameTenantWaiter = await (await send("request", "tenant-a", "a2")).json() as { status: string; position: number };
    expect(sameTenantWaiter).toMatchObject({ status: "waiting", position: 1 });
    const otherTenant = await (await send("request", "tenant-b", "b1")).json() as { status: string; fencing_token: number };
    expect(otherTenant.status).toBe("admitted");
    expect((await send("release", "tenant-a", "a1", first.fencing_token + 1)).status).toBe(200);
    expect(await (await send("release", "tenant-a", "a1", first.fencing_token + 1)).json()).toMatchObject({ released: false });
    expect(await (await send("release", "tenant-a", "a1", first.fencing_token)).json()).toMatchObject({ released: true });
    const promoted = await (await send("request", "tenant-a", "a2")).json() as { status: string; fencing_token: number };
    expect(promoted.status).toBe("admitted");
    expect(promoted.fencing_token).toBeGreaterThan(first.fencing_token);
    expect(await (await send("release", "tenant-b", "b1", otherTenant.fencing_token)).json()).toMatchObject({ released: true });
  });

  it("keeps owner-cancelled execution IDs from re-entering admission on retry", async () => {
    const storage = Object.assign(createDOStorage(), { getAlarm: async () => null, setAlarm: async () => {}, deleteAlarm: async () => {} });
    const secret = "compute-admission-cancel-secret";
    const object = new ConcurrencyDO({ storage } as never, { PLATFORM_SECRET: secret });
    const scope = { tenant_id: "tenant-a", space_id: "space-a", project_id: "project-a" };
    const send = async (path: string, body: Record<string, unknown>) => object.fetch(new Request("http://do/compute-admission/" + path, {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-internal-token": await mintInternalToken(secret, "tenant-a") },
      body: JSON.stringify({ ...scope, ...body }),
    }));
    const active = await send("request", { holder_id: "holder-active", actor_id: "owner-a", execution_id: "exec-active", global_limit: 1, tenant_limit: 1, ttl_ms: 60_000 });
    expect((await active.json()).status).toBe("admitted");
    const waiting = await send("request", { holder_id: "holder-waiting", actor_id: "member-a", execution_id: "exec-waiting", global_limit: 1, tenant_limit: 1, ttl_ms: 60_000 });
    expect((await waiting.json()).status).toBe("waiting");
    expect(await (await send("cancel-execution", { execution_id: "exec-waiting" })).json()).toMatchObject({ cancelled: true });
    const retry = await send("request", { holder_id: "holder-waiting", actor_id: "member-a", execution_id: "exec-waiting", global_limit: 1, tenant_limit: 1, ttl_ms: 60_000 });
    expect(await retry.json()).toMatchObject({ status: "cancelled" });
    const list = await send("list", {});
    expect(await list.json()).toMatchObject({ admissions: [{ execution_id: "exec-active", status: "capacity_reserved" }] });
  });

  it("retains an owner-scoped expiry receipt without turning it into a dispatch", async () => {
    const storage = Object.assign(createDOStorage(), { getAlarm: async () => null, setAlarm: async () => {}, deleteAlarm: async () => {} });
    const secret = "compute-admission-expiry-secret";
    const object = new ConcurrencyDO({ storage } as never, { PLATFORM_SECRET: secret });
    const scope = { tenant_id: "tenant-a", space_id: "space-a", project_id: "project-a" };
    const send = async (path: string, body: Record<string, unknown>) => object.fetch(new Request(`http://do/compute-admission/${path}`, {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-internal-token": await mintInternalToken(secret, "tenant-a") },
      body: JSON.stringify({ ...scope, ...body }),
    }));
    await send("request", { holder_id: "holder-active", actor_id: "owner-a", execution_id: "exec-active", global_limit: 1, tenant_limit: 1, ttl_ms: 60_000 });
    await send("request", { holder_id: "holder-waiting", actor_id: "member-a", execution_id: "exec-waiting", global_limit: 1, tenant_limit: 1, ttl_ms: 60_000 });
    storage.sql.exec("UPDATE compute_admissions SET expires_at=0 WHERE execution_id='exec-waiting'");
    const list = await (await send("list", {})).json() as { admissions: unknown[]; expired: unknown[] };
    expect(list.admissions).toHaveLength(1);
    expect(list.expired).toMatchObject([{ execution_id: "exec-waiting", actor_id: "member-a", status: "admission_expired" }]);
    expect(storage.sql.exec("SELECT COUNT(*) AS count FROM compute_admission_expirations").toArray()).toMatchObject([{ count: 1 }]);
  });

  it("shows bounded queue-full rejection receipts to the exact Project owner without calling them waiters", async () => {
    const storage = Object.assign(createDOStorage(), { getAlarm: async () => null, setAlarm: async () => {}, deleteAlarm: async () => {} });
    const secret = "compute-admission-full-secret";
    const object = new ConcurrencyDO({ storage } as never, { PLATFORM_SECRET: secret });
    const send = async (action: "request" | "list", input: Record<string, unknown> = {}) => object.fetch(new Request(`http://do/compute-admission/${action}`, {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-internal-token": await mintInternalToken(secret, "tenant-a") },
      body: JSON.stringify({ tenant_id: "tenant-a", space_id: "space-a", project_id: "project-a", ...input }),
    }));
    const requestAdmission = (n: number) => send("request", { holder_id: `holder-${n}`, actor_id: "member-a", execution_id: `execution-${n}`,
      global_limit: 1, tenant_limit: 1, ttl_ms: 60_000 });
    expect((await (await requestAdmission(0)).json()).status).toBe("admitted");
    for (let n = 1; n <= 200; n++) expect((await (await requestAdmission(n)).json()).status).toBe("waiting");
    expect(await (await requestAdmission(201)).json()).toMatchObject({ status: "full", retry_after_ms: 5_000 });

    const list = await (await send("list")).json() as { admissions: Array<{ execution_id: string }>; rejected: Array<Record<string, unknown>> };
    expect(list.admissions).toHaveLength(201);
    expect(list.admissions.some(row => row.execution_id === "execution-201")).toBe(false);
    expect(list.rejected).toEqual([expect.objectContaining({ execution_id: "execution-201", actor_id: "member-a",
      status: "capacity_queue_full", retry_from_caller: true, expires_at: expect.any(Number) })]);
    const otherProject = await (await send("list", { project_id: "project-b" })).json() as { rejected: unknown[] };
    expect(otherProject.rejected).toHaveLength(0);
  });

  it("round-robins eligible tenants before serving another waiting Project", async () => {
    const storage = Object.assign(createDOStorage(), { getAlarm: async () => null, setAlarm: async () => {}, deleteAlarm: async () => {} });
    const secret = "compute-admission-fairness-secret";
    const object = new ConcurrencyDO({ storage } as never, { PLATFORM_SECRET: secret });
    const send = async (action: "request" | "release", input: { tenant: string; space: string; project: string; actor: string; execution: string; holder: string; fence?: number }) => {
      const { tenant, space, project, actor, execution, holder, fence } = input;
      return object.fetch(new Request("http://do/compute-admission/" + action, { method: "POST",
        headers: { "content-type": "application/json", "x-naelao-internal-token": await mintInternalToken(secret, tenant) },
        body: JSON.stringify({ tenant_id: tenant, space_id: space, project_id: project, actor_id: actor, execution_id: execution,
          holder_id: holder, ...(action === "request" ? { global_limit: 2, tenant_limit: 2, ttl_ms: 60_000 } : { fencing_token: fence }) }) }));
    };
    const a0 = { tenant: "tenant-a", space: "space-a", project: "project-a1", actor: "member-a", execution: "exec-a0", holder: "holder-a0" };
    const b0 = { tenant: "tenant-b", space: "space-b", project: "project-b1", actor: "member-b", execution: "exec-b0", holder: "holder-b0" };
    const a1 = { ...a0, project: "project-a1", execution: "exec-a1", holder: "holder-a1" };
    const a2 = { ...a0, project: "project-a2", execution: "exec-a2", holder: "holder-a2" };
    const b1 = { ...b0, project: "project-b1", execution: "exec-b1", holder: "holder-b1" };
    const firstA = await (await send("request", a0)).json() as { fencing_token: number };
    const firstB = await (await send("request", b0)).json() as { fencing_token: number };
    await send("request", a1); await send("request", a2); await send("request", b1);

    await send("release", { ...a0, fence: firstA.fencing_token });
    await send("release", { ...b0, fence: firstB.fencing_token });
    const rows = storage.sql.exec("SELECT execution_id,state FROM compute_admissions").toArray() as Array<{ execution_id: string; state: string }>;
    const states = new Map(rows.map(row => [row.execution_id, row.state]));
    expect(states).toEqual(new Map([["exec-a1", "active"], ["exec-a2", "waiting"], ["exec-b1", "active"]]));
  });

  it("rotates Project and actor partitions within a tenant while keeping each leaf FIFO", async () => {
    const storage = Object.assign(createDOStorage(), { getAlarm: async () => null, setAlarm: async () => {}, deleteAlarm: async () => {} });
    const secret = "compute-admission-hierarchy-secret";
    const object = new ConcurrencyDO({ storage } as never, { PLATFORM_SECRET: secret });
    const send = async (action: "request" | "release" | "cancel", input: { execution: string; holder: string; project: string; actor: string; fence?: number }) => object.fetch(new Request(
      "http://do/compute-admission/" + action, { method: "POST", headers: { "content-type": "application/json", "x-naelao-internal-token": await mintInternalToken(secret, "tenant-a") },
      body: JSON.stringify({ tenant_id: "tenant-a", space_id: "space-a", project_id: input.project, actor_id: input.actor,
        execution_id: input.execution, holder_id: input.holder, ...(action === "request" ? { global_limit: 1, tenant_limit: 1, ttl_ms: 60_000 }
          : action === "release" ? { fencing_token: input.fence } : {}) }) }));
    const current = { execution: "current", holder: "holder-current", project: "project-middle", actor: "member-middle" };
    const olderProject = { execution: "older-project", holder: "holder-older-project", project: "project-alpha", actor: "member-alpha" };
    const firstLeaf = { execution: "first-leaf", holder: "holder-first-leaf", project: "project-zulu", actor: "member-alpha" };
    const secondLeaf = { execution: "second-leaf", holder: "holder-second-leaf", project: "project-zulu", actor: "member-alpha" };
    const otherMember = { execution: "other-member", holder: "holder-other-member", project: "project-zulu", actor: "member-zulu" };
    const currentLease = await (await send("request", current)).json() as { fencing_token: number };
    await send("request", olderProject); await send("request", firstLeaf); await send("request", secondLeaf); await send("request", otherMember);
    await send("release", { ...current, fence: currentLease.fencing_token });
    await send("cancel", olderProject);
    const firstLease = storage.sql.exec("SELECT fencing_token FROM compute_admissions WHERE holder_id=?", firstLeaf.holder).toArray()[0] as { fencing_token: number };
    expect(firstLease.fencing_token).toBeGreaterThan(0);
    await send("release", { ...firstLeaf, fence: firstLease.fencing_token });
    const rows = storage.sql.exec("SELECT execution_id,state FROM compute_admissions").toArray() as Array<{ execution_id: string; state: string }>;
    const states = new Map(rows.map(row => [row.execution_id, row.state]));
    expect(states).toEqual(new Map([["second-leaf", "waiting"], ["other-member", "active"]]));
  });

  it("caps caller supplied slot capacity and cannot turn a malformed request into unlimited admission", async () => {
    const storage = Object.assign(createDOStorage(), {
      getAlarm: async () => null,
      setAlarm: async () => {},
      deleteAlarm: async () => {},
    });
    const object = new ConcurrencyDO({ storage } as never, {});
    const acquire = (holder: string, limit: number) => object.fetch(new Request("http://do/acquire", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "resource", holder_id: holder, limit }),
    }));

    for (let i = 0; i < 100; i++) {
      const response = await acquire(`holder-${i}`, 1_000_000);
      expect((await response.json()).granted).toBe(true);
    }
    const overflow = await acquire("holder-overflow", 1_000_000);
    expect(await overflow.json()).toMatchObject({ granted: false, active: 100, limit: 100 });
    const fractional = await acquire("holder-fractional", 0.5);
    expect(fractional.status).toBe(400);
  });

  it("rejects malformed slot input and clamps leases to the stale-slot ceiling", async () => {
    const storage = Object.assign(createDOStorage(), {
      getAlarm: async () => null,
      setAlarm: async () => {},
      deleteAlarm: async () => {},
    });
    const object = new ConcurrencyDO({ storage } as never, {});
    const send = (body: string) => object.fetch(new Request("http://do/acquire", {
      method: "POST", headers: { "content-type": "application/json" }, body,
    }));
    expect((await send("null")).status).toBe(400);
    expect((await send(JSON.stringify({ key: "x".repeat(513), holder_id: "worker" }))).status).toBe(400);
    expect((await send(JSON.stringify({ key: "resource", holder_id: "worker", ttl_ms: 1.5 }))).status).toBe(400);
    expect((await send(JSON.stringify({ key: "resource", holder_id: 42 }))).status).toBe(400);
    const accepted = await send(JSON.stringify({ key: "resource", holder_id: "worker", ttl_ms: Number.MAX_SAFE_INTEGER }));
    expect(accepted.status).toBe(200);
    const row = storage.sql.exec("SELECT expires_at - acquired_at AS ttl FROM slots WHERE key = ?", "resource").toArray()[0] as { ttl: number };
    expect(row.ttl).toBe(30 * 60 * 1000);
  });

  it("does not count an expired but not-yet-swept slot as active", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const storage = Object.assign(createDOStorage(), {
      getAlarm: async () => null,
      setAlarm: async () => {},
      deleteAlarm: async () => {},
    });
    const object = new ConcurrencyDO({ storage } as never, {});
    await object.fetch(new Request("http://do/acquire", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "brief", holder_id: "worker", ttl_ms: 1000 }),
    }));
    vi.advanceTimersByTime(1001);
    const status = await object.fetch(new Request("http://do/status?key=brief"));
    expect(await status.json()).toMatchObject({ key: "brief", active: 0 });
    vi.useRealTimers();
  });
});

describe("ConcurrencyDO outbound pacing", () => {
  it("spaces reservations to no more than five requests per second", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const { instance } = harness();
    const pending = Array.from({ length: 6 }, () => instance.paceOutboundRequest({ domain: "https://api.hubspot.com/path", maxPerSecond: 5 }));
    await vi.advanceTimersByTimeAsync(1_000);
    const releases = (await Promise.all(pending)).map((result) => result.releasedAt);
    expect(releases).toEqual(releases.map((_, index) => releases[0]! + index * 200));
    expect(releases[5]! - releases[0]!).toBe(1_000);
    vi.useRealTimers();
  });

  it("does not allow callers to override the five requests per second ceiling", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const { instance } = harness();
    const pending = Array.from({ length: 6 }, () => instance.paceOutboundRequest({ domain: "api.example.com", maxPerSecond: 500 }));
    await vi.advanceTimersByTimeAsync(1_000);
    const releases = (await Promise.all(pending)).map((result) => result.releasedAt);
    expect(releases[5]! - releases[0]!).toBe(1_000);
    vi.useRealTimers();
  });

  it("bounds the persisted wait queue and rejects excess work without extending it", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const { instance, pacers } = harness();
    const queued = Array.from({ length: 151 }, () =>
      instance.paceOutboundRequest({ domain: "api.example.com", maxPerSecond: 5 })
    );
    const scheduledUntil = pacers.get("api.example.com");
    await expect(
      instance.paceOutboundRequest({ domain: "api.example.com", maxPerSecond: 5 })
    ).rejects.toThrow("outbound_pacer_queue_full");
    expect(pacers.get("api.example.com")).toBe(scheduledUntil);
    const overflow = await instance.fetch(new Request("http://do/outbound/pace", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ domain: "api.example.com", maxPerSecond: 5 }),
    }));
    expect(overflow.status).toBe(429);
    expect(await overflow.json()).toMatchObject({ error_code: "pacer_queue_full" });
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(Promise.all(queued)).resolves.toHaveLength(151);
    vi.useRealTimers();
  });

  it("rejects malformed pacing domains and rates before reserving state", async () => {
    const h = harness();
    const send = (body: string) => h.instance.fetch(new Request("http://do/outbound/pace", {
      method: "POST", headers: { "content-type": "application/json" }, body,
    }));
    expect((await send("null")).status).toBe(400);
    expect((await send(JSON.stringify({ domain: 42 }))).status).toBe(400);
    expect((await send(JSON.stringify({ domain: "ftp://example.com" }))).status).toBe(400);
    expect((await send(JSON.stringify({ domain: "https://user:secret@example.com" }))).status).toBe(400);
    expect((await send(JSON.stringify({ domain: "example.com", maxPerSecond: 1.5 }))).status).toBe(400);
    expect(h.pacers.size).toBe(0);
  });

  it("rejects malformed appointment hold identifiers without storing rows", async () => {
    const h = harness();
    const send = (body: string) => h.instance.fetch(new Request("http://do/slot-holds/acquire", {
      method: "POST", headers: { "content-type": "application/json" }, body,
    }));
    expect((await send("null")).status).toBe(400);
    expect((await send(JSON.stringify({ slotKey: "slot", holderId: 4 }))).status).toBe(400);
    expect((await send(JSON.stringify({ calendarId: "cal", slotIsoTime: "tomorrow", holderId: "worker" }))).status).toBe(400);
    expect(h.holds.size).toBe(0);
  });
});
