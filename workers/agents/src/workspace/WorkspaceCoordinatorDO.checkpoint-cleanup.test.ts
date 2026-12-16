import { mintInternalToken } from "@naelao/http";
import { describe, expect, it } from "vitest";
import { WorkspaceCoordinatorDO } from "./WorkspaceCoordinatorDO.js";
import { sha256Hex } from "./workspace-contract.js";

// D15-01 (master spec D15.M1.3, lines 5755-5770): every early return on the checked
// publication path must leave no uploaded content objects and no upload-intent record behind.

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const scope = { tenantId: "tenant", spaceId: "space", projectId: "project", jurisdiction: "global" as const };
const scopePrefix = `workspace-v1/${scope.tenantId}/${scope.spaceId}/${scope.projectId}/${scope.jurisdiction}`;

class Storage {
  values = new Map<string, unknown>();
  transactionCount = 0;
  failOnTransaction: number | null = null;
  async get<T>(key: string): Promise<T | undefined> { return this.values.get(key) as T | undefined; }
  async list<T>({ prefix = "", limit = 1000 }: { prefix?: string; limit?: number } = {}): Promise<Map<string, T>> {
    return new Map([...this.values.entries()].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b)).slice(0, limit) as Array<[string, T]>);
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
    this.transactionCount += 1;
    if (this.transactionCount === this.failOnTransaction) {
      throw new Error("simulated crash between R2 put and transaction");
    }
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
    async list({ prefix }: { prefix: string }) { return { objects: [...objects.keys()].filter(key => key.startsWith(prefix)).map(key => ({ key, etag: key, size: objects.get(key)!.byteLength, uploaded: new Date(0), httpMetadata: {}, customMetadata: {} })), truncated: false }; },
    async delete(keys: string | string[]) { for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key); },
  };
  const env = { PLATFORM_SECRET: "secret", SCRIPTS_R2: r2 as unknown as R2Bucket, LIVE_WORKSPACE_ENABLED: "false", UNIFIED_WORKSPACE_ENABLED: "false", WORKER_BRANCH_RETENTION_ENABLED: "false" };
  const instance = new WorkspaceCoordinatorDO({ storage } as never, env as never);
  return { instance, storage, objects };
}

async function call(instance: WorkspaceCoordinatorDO, path: string, body?: unknown) {
  const headers = new Headers({ "x-naelao-tenant-id": "tenant", "x-naelao-internal-token": await mintInternalToken("secret", "tenant") });
  if (body) headers.set("content-type", "application/json");
  return instance.fetch(new Request(`https://workspace${path}`, { method: body ? "POST" : "GET", headers, ...(body ? { body: JSON.stringify(body) } : {}) }));
}

async function initializeWithOneFile() {
  const ctx = setup();
  const baseBytes = new TextEncoder().encode("base");
  const baseHash = await sha256Hex(baseBytes);
  const baseKey = `${scopePrefix}/content/${baseHash}`;
  ctx.objects.set(baseKey, baseBytes);
  const initialized = await call(ctx.instance, "/v1/initialize", { scope, branch: "main", entries: [{ path: "base.txt", sha256: baseHash, size: baseBytes.byteLength, executable: false, objectKey: baseKey }] });
  expect(initialized.status).toBe(200);
  const opened = await call(ctx.instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime", allocationGeneration: 1 });
  const { session } = await opened.json() as { session: { id: string } };
  return { ...ctx, sessionId: session.id, baseHash, baseKey };
}

function uploadIntentKeys(storage: Storage): string[] {
  return [...storage.values.keys()].filter(key => key.startsWith("upload-intent:"));
}

describe("WorkspaceCoordinatorDO checkpoint cleanup on early return (D15-01)", () => {
  it("T0-1: an oversize third file returns 413 and leaves no uploaded objects and no upload intent", async () => {
    const { instance, storage, objects, sessionId, baseHash, baseKey } = await initializeWithOneFile();
    const objectsBefore = new Set(objects.keys());
    const oversize = Buffer.alloc(MAX_FILE_BYTES + 1, 0x61).toString("base64");
    const response = await call(instance, "/v1/checkpoint", {
      sessionId, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "t0-1-oversize",
      changes: [
        { path: "one.txt", expectedHash: null, contentBase64: btoa("one") },
        { path: "two.txt", expectedHash: null, contentBase64: btoa("two") },
        { path: "big.bin", expectedHash: null, contentBase64: oversize },
        { path: "four.txt", expectedHash: null, contentBase64: btoa("four") },
        { path: "five.txt", expectedHash: null, contentBase64: btoa("five") },
      ],
    });
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error_code: "workspace_file_limit_exceeded" });
    expect(new Set(objects.keys())).toEqual(objectsBefore);
    expect(objects.has(baseKey)).toBe(true);
    expect(await sha256Hex(new TextEncoder().encode("one"))).not.toBe(baseHash);
    expect(uploadIntentKeys(storage)).toEqual([]);
    const head = await call(instance, "/v1/head?branch=main");
    expect(await head.json()).toMatchObject({ head: { revision: 1 } });
  });

  it("T0-2: replaying an idempotency key with a different body returns 409 idempotency_conflict", async () => {
    const { instance, sessionId } = await initializeWithOneFile();
    const first = await call(instance, "/v1/checkpoint", {
      sessionId, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "t0-2-replay",
      changes: [{ path: "a.txt", expectedHash: null, contentBase64: btoa("first") }],
    });
    expect(first.status).toBe(200);
    const replay = await call(instance, "/v1/checkpoint", {
      sessionId, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "t0-2-replay",
      changes: [{ path: "a.txt", expectedHash: null, contentBase64: btoa("different") }],
    });
    expect(replay.status).toBe(409);
    expect(await replay.json()).toMatchObject({ error_code: "idempotency_conflict" });
  });

  it("T0-3: a crash between the R2 put and the commit leaves the head unchanged and the retry publishes once", async () => {
    const { instance, storage, objects, sessionId } = await initializeWithOneFile();
    const body = {
      sessionId, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "t0-3-crash",
      changes: [{ path: "crash.txt", expectedHash: null, contentBase64: btoa("crash body") }],
    };
    // Transactions 1 and 2 are the content and manifest protectUpload calls; transaction 3 is the commit.
    storage.failOnTransaction = storage.transactionCount + 3;
    await expect(call(instance, "/v1/checkpoint", body)).rejects.toThrow("simulated crash");
    expect(await (await call(instance, "/v1/head?branch=main")).json()).toMatchObject({ head: { revision: 1 } });
    const orphanContentKey = `${scopePrefix}/content/${await sha256Hex(new TextEncoder().encode("crash body"))}`;
    expect(objects.has(orphanContentKey)).toBe(true);
    storage.failOnTransaction = null;
    const retry = await call(instance, "/v1/checkpoint", body);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({ publication: { status: "published", revision: 2 } });
  });
});
