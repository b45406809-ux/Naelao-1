import { mintInternalToken } from "@naelao/http";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceCoordinatorDO } from "./WorkspaceCoordinatorDO.js";
import { sha256Hex } from "./workspace-contract.js";

// D15-12 (master spec D15.M1.3 levers and metric WS-CHECKPOINT-LAT, lines ~5920 and ~132): a
// checkpoint by stage id must publish the staged bytes without re-encoding them to base64 inside
// the coordinator. The test pins correctness (same head and content hashes as a direct checkpoint)
// and prints a deterministic local benchmark (fixed seeds, fixed sizes, in-memory R2 and storage).
// Timings are local and are not a staging number.

const scope = { tenantId: "tenant", spaceId: "space", projectId: "project", jurisdiction: "global" as const };
const FILE_BYTES = 100 * 1024;
const RUNS = 15;
const COUNTS = [1, 10, 100];

class Storage {
  values = new Map<string, unknown>();
  async get<T>(key: string): Promise<T | undefined> { return this.values.get(key) as T | undefined; }
  async list<T>({ prefix = "", limit = 1000, startAfter }: { prefix?: string; limit?: number; startAfter?: string } = {}): Promise<Map<string, T>> {
    return new Map([...this.values.entries()].filter(([key]) => key.startsWith(prefix) && (!startAfter || key > startAfter))
      .sort(([a], [b]) => a.localeCompare(b)).slice(0, limit) as Array<[string, T]>);
  }
  async put(key: string, value: unknown): Promise<void> { this.values.set(key, structuredClone(value)); }
  async delete(key: string | string[]): Promise<boolean> {
    if (Array.isArray(key)) { let deleted = false; for (const item of key) deleted = this.values.delete(item) || deleted; return deleted; }
    return this.values.delete(key);
  }
  async getAlarm(): Promise<number | null> { return null; }
  async setAlarm(): Promise<void> { /* no alarms in these tests */ }
  async deleteAlarm(): Promise<void> { /* no alarms in these tests */ }
  private queue = Promise.resolve();
  async transaction<T>(callback: (txn: this) => Promise<T>): Promise<T> {
    const next = this.queue.then(() => callback(this));
    this.queue = next.then(() => undefined, () => undefined);
    return next;
  }
}

function setup() {
  const storage = new Storage();
  const objects = new Map<string, Uint8Array>();
  const r2 = {
    async get(key: string) {
      const bytes = objects.get(key);
      return bytes ? { etag: key, size: bytes.byteLength, httpMetadata: {}, customMetadata: {}, async arrayBuffer() { return bytes.slice().buffer; } } : null;
    },
    async put(key: string, value: ArrayBuffer | ArrayBufferView | string, options?: { onlyIf?: { etagDoesNotMatch?: string } }) {
      if (options?.onlyIf?.etagDoesNotMatch === "*" && objects.has(key)) return null;
      const bytes = typeof value === "string" ? new TextEncoder().encode(value)
        : value instanceof Uint8Array ? value.slice() : ArrayBuffer.isView(value) ? new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)) : new Uint8Array(value);
      objects.set(key, bytes);
      return { key, size: bytes.byteLength };
    },
    async head(key: string) { const bytes = objects.get(key); return bytes ? { key, etag: key, size: bytes.byteLength } : null; },
    async list({ prefix, limit = 1000, cursor }: { prefix: string; limit?: number; cursor?: string }) {
      const keys = [...objects.keys()].filter(key => key.startsWith(prefix)).sort();
      const start = cursor ? Number(cursor) : 0;
      const end = Math.min(keys.length, start + limit);
      const truncated = end < keys.length;
      return { objects: keys.slice(start, end).map(key => ({ key, etag: key, size: objects.get(key)!.byteLength, uploaded: new Date(0), httpMetadata: {}, customMetadata: {} })), truncated, ...(truncated ? { cursor: String(end) } : {}) };
    },
    async delete(keys: string | string[]) { for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key); },
  };
  const env = { PLATFORM_SECRET: "secret", SCRIPTS_R2: r2 as unknown as R2Bucket, LIVE_WORKSPACE_ENABLED: "false", UNIFIED_WORKSPACE_ENABLED: "false", WORKER_BRANCH_RETENTION_ENABLED: "false" };
  return { instance: new WorkspaceCoordinatorDO({ storage } as never, env as never), storage, objects };
}

async function call(instance: WorkspaceCoordinatorDO, path: string, body?: unknown) {
  const headers = new Headers({ "x-naelao-tenant-id": "tenant", "x-naelao-internal-token": await mintInternalToken("secret", "tenant") });
  if (body) headers.set("content-type", "application/json");
  return instance.fetch(new Request(`https://workspace${path}`, { method: body ? "POST" : "GET", headers, ...(body ? { body: JSON.stringify(body) } : {}) }));
}

// Deterministic bytes: a 32-bit LCG per file, so every run hashes the same content.
function fileBytes(index: number): Uint8Array {
  const out = new Uint8Array(FILE_BYTES);
  let state = (index + 1) * 2654435761 >>> 0;
  for (let i = 0; i < out.length; i += 1) { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; out[i] = state >>> 24; }
  return out;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

async function openSession(instance: WorkspaceCoordinatorDO): Promise<string> {
  const opened = await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime", allocationGeneration: 1 });
  return ((await opened.json()) as { session: { id: string } }).session.id;
}

async function initialize(instance: WorkspaceCoordinatorDO, objects: Map<string, Uint8Array>): Promise<void> {
  const base = new TextEncoder().encode("base");
  const baseHash = await sha256Hex(base);
  const prefix = `workspace-v1/${scope.tenantId}/${scope.spaceId}/${scope.projectId}/${scope.jurisdiction}`;
  objects.set(`${prefix}/content/${baseHash}`, base);
  const response = await call(instance, "/v1/initialize", { scope, branch: "main", entries: [{ path: "base.txt", sha256: baseHash, size: base.byteLength, executable: false, objectKey: `${prefix}/content/${baseHash}` }] });
  expect(response.status).toBe(200);
}

function percentile(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!;
}

describe("stage then checkpoint latency and equivalence (D15-12)", () => {
  it("publishes staged bytes with the same head and content hashes as a direct checkpoint", async () => {
    const staged = setup();
    await initialize(staged.instance, staged.objects);
    const stagedSession = await openSession(staged.instance);
    const direct = setup();
    await initialize(direct.instance, direct.objects);
    const directSession = await openSession(direct.instance);
    const changes = [0, 1, 2].map(index => ({ path: `f${index}.bin`, expectedHash: null, contentBase64: toBase64(fileBytes(index)) }));
    expect((await call(staged.instance, "/v1/stage", { sessionId: stagedSession, stageId: "st-equal-1", allocationGeneration: 1, fence: 0, changes })).status).toBe(200);
    const viaStage = await call(staged.instance, "/v1/checkpoint", { sessionId: stagedSession, stageId: "st-equal-1", allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "equal-stage" });
    const viaDirect = await call(direct.instance, "/v1/checkpoint", { sessionId: directSession, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "equal-direct", changes });
    expect(viaStage.status).toBe(200);
    expect(viaDirect.status).toBe(200);
    const stagedHead = ((await (await call(staged.instance, "/v1/head?branch=main")).json()) as { head: { revision: number; manifestHash: string } }).head;
    const directHead = ((await (await call(direct.instance, "/v1/head?branch=main")).json()) as { head: { revision: number; manifestHash: string } }).head;
    expect(stagedHead.revision).toBe(directHead.revision);
    expect(stagedHead.manifestHash).toBe(directHead.manifestHash);
  });

  it("replays a stage-based checkpoint with the same key and returns the same receipt", async () => {
    const { instance, objects } = setup();
    await initialize(instance, objects);
    const sessionId = await openSession(instance);
    await call(instance, "/v1/stage", { sessionId, stageId: "st-replay", allocationGeneration: 1, fence: 0, changes: [{ path: "r.bin", expectedHash: null, contentBase64: toBase64(fileBytes(9)) }] });
    const first = await call(instance, "/v1/checkpoint", { sessionId, stageId: "st-replay", allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "replay-key" });
    const replay = await call(instance, "/v1/checkpoint", { sessionId, stageId: "st-replay", allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "replay-key" });
    expect(first.status).toBe(200);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(await first.json());
  });

  it("checkpoint by stage id performs no base64 encode or decode of the staged bytes", async () => {
    const { instance, objects } = setup();
    await initialize(instance, objects);
    const sessionId = await openSession(instance);
    const changes = [0, 1, 2].map(index => ({ path: `n${index}.bin`, expectedHash: null, contentBase64: toBase64(fileBytes(index)) }));
    expect((await call(instance, "/v1/stage", { sessionId, stageId: "st-nobase64", allocationGeneration: 1, fence: 0, changes })).status).toBe(200);
    // Mint the internal token before spying so only the checkpoint's own conversions are counted.
    const headers = new Headers({ "x-naelao-tenant-id": "tenant", "x-naelao-internal-token": await mintInternalToken("secret", "tenant"), "content-type": "application/json" });
    const body = JSON.stringify({ sessionId, stageId: "st-nobase64", allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "nobase64" });
    const encode = vi.spyOn(globalThis, "btoa");
    const decode = vi.spyOn(globalThis, "atob");
    try {
      const response = await instance.fetch(new Request("https://workspace/v1/checkpoint", { method: "POST", headers, body }));
      expect(response.status).toBe(200);
      expect(encode).not.toHaveBeenCalled();
      expect(decode).not.toHaveBeenCalled();
    } finally {
      encode.mockRestore();
      decode.mockRestore();
    }
  });

  it("replays a receipt written with the legacy base64 change-set hash and refuses a different body", async () => {
    const { instance, storage, objects } = setup();
    await initialize(instance, objects);
    const sessionId = await openSession(instance);
    const bytes = fileBytes(7);
    await call(instance, "/v1/stage", { sessionId, stageId: "st-legacy", allocationGeneration: 1, fence: 0, changes: [{ path: "l.bin", expectedHash: null, contentBase64: toBase64(bytes) }] });
    const first = await call(instance, "/v1/checkpoint", { sessionId, stageId: "st-legacy", allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "legacy-key" });
    expect(first.status).toBe(200);
    // Rewrite the stored receipt as the pre-D15-12 code wrote it: the hash of the base64 JSON form.
    const stage = storage.values.get(`stage:${sessionId}:st-legacy`) as { changes: Array<{ path: string; expectedHash: string | null; contentType?: string }> };
    const legacyRows = stage.changes.map(item => ({ path: item.path, expectedHash: item.expectedHash, contentBase64: toBase64(bytes), ...(item.contentType ? { contentType: item.contentType } : {}) }));
    const legacyHash = await sha256Hex(new TextEncoder().encode(JSON.stringify(legacyRows)));
    const receiptStoreKey = [...storage.values.keys()].find(key => key.startsWith("receipt:") && key.endsWith(":legacy-key"));
    expect(receiptStoreKey).toBeDefined();
    const receipt = storage.values.get(receiptStoreKey!) as { changeSetHash: string };
    storage.values.set(receiptStoreKey!, { ...receipt, changeSetHash: legacyHash });
    const replay = await call(instance, "/v1/checkpoint", { sessionId, stageId: "st-legacy", allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "legacy-key" });
    expect(replay.status).toBe(200);
    const different = await call(instance, "/v1/checkpoint", { sessionId, changes: [{ path: "l.bin", expectedHash: null, contentBase64: toBase64(fileBytes(8)) }], allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "legacy-key" });
    expect(different.status).toBe(409);
  });

  it("prints the local benchmark for 1, 10 and 100 staged files of 100 KB", async () => {
    const rows: string[] = [];
    for (const count of COUNTS) {
      const timings: number[] = [];
      const bodies = Array.from({ length: count }, (_, index) => ({ path: `b${index}.bin`, expectedHash: null as null, contentBase64: toBase64(fileBytes(index)) }));
      for (let run = 0; run < RUNS; run += 1) {
        const { instance, objects } = setup();
        await initialize(instance, objects);
        const sessionId = await openSession(instance);
        expect((await call(instance, "/v1/stage", { sessionId, stageId: `st-bench-${count}-${run}`, allocationGeneration: 1, fence: 0, changes: bodies })).status).toBe(200);
        const started = performance.now();
        const response = await call(instance, "/v1/checkpoint", { sessionId, stageId: `st-bench-${count}-${run}`, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: `bench-${count}-${run}` });
        timings.push(performance.now() - started);
        expect(response.status).toBe(200);
      }
      const sorted = [...timings].sort((a, b) => a - b);
      rows.push(`files=${count} p50=${percentile(sorted, 50).toFixed(1)}ms p95=${percentile(sorted, 95).toFixed(1)}ms runs=${RUNS}`);
    }
    console.log(`WS-CHECKPOINT-LAT local benchmark (stage id checkpoint, 100 KB files): ${rows.join(" | ")}`);
    expect(rows).toHaveLength(COUNTS.length);
  }, 120_000);
});

describe("raw staged uploads (D15-12)", () => {
  async function upload(instance: WorkspaceCoordinatorDO, query: Record<string, string>, bytes: Uint8Array) {
    const headers = new Headers({ "x-naelao-tenant-id": "tenant", "x-naelao-internal-token": await mintInternalToken("secret", "tenant"), "content-type": "application/octet-stream" });
    return instance.fetch(new Request(`https://workspace/v1/stage-blob?${new URLSearchParams(query)}`, { method: "POST", headers, body: bytes }));
  }

  it("publishes an uploaded file by its hash", async () => {
    const { instance, objects } = setup();
    await initialize(instance, objects);
    const sessionId = await openSession(instance);
    const bytes = fileBytes(4);
    const stageId = "st-raw";
    const uploaded = await upload(instance, { sessionId, stageId, runtimeId: "runtime", allocationGeneration: "1", fence: "0" }, bytes);
    expect(uploaded.status, await uploaded.clone().text()).toBe(200);
    const { sha256 } = await uploaded.json() as { sha256: string };
    expect(sha256).toBe(await sha256Hex(bytes));
    const change = { path: "raw.bin", expectedHash: null, stagedSha256: sha256 };
    expect((await call(instance, "/v1/stage", { sessionId, stageId, allocationGeneration: 1, fence: 0, changes: [change] })).status).toBe(200);
    const done = await call(instance, "/v1/checkpoint", { sessionId, stageId, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "raw-1" });
    expect(await done.json()).toMatchObject({ publication: { status: "published", appliedPaths: ["raw.bin"] } });
    expect([...objects].some(([key, value]) => key.endsWith(`/content/${sha256}`) && value.byteLength === bytes.byteLength)).toBe(true);
  });

  it("refuses a stale writer and a hash that was never uploaded", async () => {
    const { instance, objects } = setup();
    await initialize(instance, objects);
    const sessionId = await openSession(instance);
    const stale = await upload(instance, { sessionId, stageId: "st-x", runtimeId: "runtime", allocationGeneration: "1", fence: "7" }, fileBytes(1));
    expect(await stale.json()).toEqual({ error_code: "stale_fence" });
    const other = await upload(instance, { sessionId, stageId: "st-x", runtimeId: "someone-else", allocationGeneration: "1", fence: "0" }, fileBytes(1));
    expect(other.status).toBe(403);
    const missing = await call(instance, "/v1/stage", { sessionId, stageId: "st-x", allocationGeneration: 1, fence: 0, changes: [{ path: "a.bin", expectedHash: null, stagedSha256: "a".repeat(64) }] });
    expect(await missing.json()).toEqual({ error_code: "workspace_stage_blob_missing" });
  });
});
