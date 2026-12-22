import { mintInternalToken, verifyInternalToken } from "@naelao/http";
import { describe, expect, it, vi } from "vitest";
import { LiveRuntimeControlDO } from "./LiveRuntimeControlDO.js";
import { WorkspaceCoordinatorDO } from "./WorkspaceCoordinatorDO.js";
import { sha256Hex } from "./workspace-contract.js";
import { publishWorkspaceManualResolution } from "./workspace-manual-resolution.js";

class Storage {
  values = new Map<string, unknown>();
  alarmAt: number | null = null;
  private transactionQueue = Promise.resolve();
  async get<T>(key: string): Promise<T | undefined> { return this.values.get(key) as T | undefined; }
  async list<T>({ prefix = "", startAfter, limit = 1000 }: { prefix?: string; startAfter?: string; limit?: number } = {}): Promise<Map<string, T>> {
    return new Map([...this.values.entries()].filter(([key]) => key.startsWith(prefix) && (!startAfter || key > startAfter)).sort(([a], [b]) => a.localeCompare(b)).slice(0, limit) as Array<[string, T]>);
  }
  async put(key: string, value: unknown): Promise<void> { this.values.set(key, structuredClone(value)); }
  async delete(key: string | string[]): Promise<boolean> {
    if (Array.isArray(key)) { let deleted = false; for (const item of key) deleted = this.values.delete(item) || deleted; return deleted; }
    return this.values.delete(key);
  }
  async deleteAll(): Promise<void> { this.values.clear(); }
  async getAlarm(): Promise<number | null> { return this.alarmAt; }
  async setAlarm(scheduledTime: number | Date): Promise<void> { this.alarmAt = scheduledTime instanceof Date ? scheduledTime.getTime() : scheduledTime; }
  async deleteAlarm(): Promise<void> { this.alarmAt = null; }
  async transaction<T>(callback: (txn: this) => Promise<T>): Promise<T> {
    const next = this.transactionQueue.then(() => callback(this));
    this.transactionQueue = next.then(() => undefined, () => undefined);
    return next;
  }
}

function setup(options: { retentionEnabled?: boolean; liveEnabled?: boolean; liveVerifier?: boolean; unifiedEnabled?: boolean; runtimeControl?: "ok" | "flush_failure" | "activation_failure" | "oversized";
  analytics?: boolean; analyticsFailure?: boolean;
  candidateSelection?: { runtimeId: string; allocationGeneration: number };
  authorityMissing?: string[];
  runtimeControlNamespace?: { idFromName(name: string): unknown; get(id: unknown): Fetcher } } = {}) {
  const storage = new Storage();
  const objects = new Map<string, Uint8Array>();
  const metadata = new Map<string, { contentType?: string }>();
  const customMetadata = new Map<string, Record<string, string>>();
  let runtimeResponseCancelled = false;
  const verificationState = { authorized: true };
  const r2: Record<string, (...args: never[]) => unknown> = {
    async get(key: string) {
      const bytes = objects.get(key);
      return bytes ? { etag: testEtag(key, bytes), size: bytes.byteLength, httpMetadata: metadata.get(key) ?? {}, async arrayBuffer() { return bytes.slice().buffer; } } : null;
    },
    async put(key: string, value: string | ArrayBuffer | ArrayBufferView | ReadableStream, options?: { onlyIf?: { etagDoesNotMatch?: string }; httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> }) {
      if (options?.onlyIf?.etagDoesNotMatch === "*" && objects.has(key)) return null;
      const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value instanceof Uint8Array ? value : new Uint8Array(value as ArrayBuffer);
      objects.set(key, bytes.slice());
      if (options?.httpMetadata) metadata.set(key, options.httpMetadata);
      if (options?.customMetadata) customMetadata.set(key, options.customMetadata);
      return { key, size: bytes.byteLength };
    },
    async head(key: string) { const bytes = objects.get(key); return bytes ? { key, etag: testEtag(key, bytes), size: bytes.byteLength } : null; },
    async list({ prefix, cursor, limit = 1000 }: { prefix: string; cursor?: string; limit?: number }) {
      const after = cursor ? atob(cursor.slice("opaque:".length)) : "";
      const matching = [...objects.keys()].filter(key => key.startsWith(prefix) && (!after || key > after)).sort();
      const selected = matching.slice(0, limit);
      const truncated = matching.length > selected.length;
      return { objects: selected.map(key => ({ key, etag: testEtag(key, objects.get(key)!), uploaded: new Date(0), size: objects.get(key)!.byteLength, httpMetadata: metadata.get(key) ?? {}, customMetadata: customMetadata.get(key) ?? {} })), truncated, cursor: truncated && selected.length ? `opaque:${btoa(selected.at(-1)!)}` : undefined };
    },
    async delete(keys: string | string[]) { for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key); },
  };
  const verifier = options.liveVerifier ?? options.liveEnabled ? { async fetch(request: Request) {
    const body = await request.json() as { preferredRuntimeId: string; preferredAllocationGeneration: number };
    if (!verificationState.authorized) return Response.json({ verified: false, missing: ["authorizationRevoked"] });
    if (options.authorityMissing?.length) return Response.json({ verified: false, missing: options.authorityMissing });
    const selection = options.candidateSelection;
    const runtimeId = selection?.runtimeId ?? body.preferredRuntimeId;
    const allocationGeneration = selection?.allocationGeneration ?? body.preferredAllocationGeneration;
    const complete = { authorized: true, residencyAllowed: true, liveMountReady: true, fuseReady: true, incrementalSyncReady: true,
      flushReady: true, reconnectGenerationCheck: true, authenticatedTransport: true, billingReserved: true, budgetReserved: true,
      runtimeAccountingReady: true, runtimeId, runtimeType: "cloudflare-computer", templateId: "cloudflare-live",
      templateDigest: `sha256:${"a".repeat(64)}`, region: "wnam", authorizationId: `owner:${runtimeId}`,
      authorizationEpoch: allocationGeneration, residencyPolicyId: "residency-global",
      allocationId: `allocation-${allocationGeneration}`, allocationGeneration,
      billingReservationId: `billing-${allocationGeneration}`, budgetReservationId: `budget-${allocationGeneration}`, verifiedAt: Date.now() };
    return Response.json({ verified: true, evidence: complete,
      ...(selection ? { candidateSearchPerformed: true } : {}) });
  } } : undefined;
  const runtimeControl = options.runtimeControl ? { async fetch(request: Request) {
    const body = await request.json() as Record<string, unknown>;
    const path = new URL(request.url).pathname;
    if (path.endsWith("/checkpoint/sync") && options.runtimeControl === "oversized") return new Response(
      new ReadableStream<Uint8Array>({ cancel() { runtimeResponseCancelled = true; } }),
      { headers: { "content-type": "application/json", "content-length": String(30 * 1024 * 1024 + 1) } },
    );
    if (path.endsWith("/checkpoint/sync")) return Response.json({ synced: true, nonce: body.nonce, requestId: body.requestId,
      sessionId: body.sessionId, runtimeId: body.runtimeId, allocationGeneration: body.allocationGeneration, fence: body.fence,
      changes: [{ path: "live.txt", expectedHash: null, contentBase64: btoa("live checkpoint") }], cursor: "runtime-cursor-1" });
    if (path.endsWith("/checkpoint/ack")) return Response.json({ acknowledged: true });
    if (path.endsWith("/prepare")) {
      if (options.runtimeControl === "flush_failure") return Response.json({ prepared: false, error_code: "flush_failed" }, { status: 503 });
      return Response.json({ prepared: true, receipt: {
        id: "flush-verified", nonce: body.nonce, sessionId: body.sessionId, runtimeId: body.runtimeId,
        allocationGeneration: body.allocationGeneration, fence: body.fence, revision: 1,
        writeAdmissionStopped: true, inFlightDrained: true, filesystemFlushed: true,
        flushMethod: "fsync", flushCompletedAt: Date.now(),
      } });
    }
    if (path.endsWith("/activate")) {
      if (options.runtimeControl === "activation_failure") return Response.json({ activated: false }, { status: 503 });
      return Response.json({ activated: true, nonce: body.nonce, sessionId: body.sessionId, runtimeId: body.runtimeId,
        allocationGeneration: body.allocationGeneration, fence: body.fence, revision: body.revision });
    }
    return Response.json({ aborted: true });
  } } : undefined;
  const analyticsPoints: Array<{ blobs: string[]; doubles: number[] }> = [];
  const analytics = options.analytics ? { writeDataPoint(point: { blobs: string[]; doubles: number[] }) {
    if (options.analyticsFailure) throw new Error("analytics unavailable");
    analyticsPoints.push(structuredClone(point));
  } } : undefined;
  const env = { PLATFORM_SECRET: "secret", SCRIPTS_R2: r2 as unknown as R2Bucket, LIVE_WORKSPACE_ENABLED: options.liveEnabled ? "true" : "false",
    ...(analytics ? { ANALYTICS: analytics as unknown as AnalyticsEngineDataset } : {}),
    ...(verifier ? { LIVE_CAPABILITY_VERIFIER: verifier as unknown as Fetcher } : {}),
    ...(runtimeControl ? { LIVE_RUNTIME_CONTROL: runtimeControl as unknown as Fetcher } : {}),
    ...(options.runtimeControlNamespace ? { LIVE_RUNTIME_CONTROL_DO: options.runtimeControlNamespace } : {}),
    UNIFIED_WORKSPACE_ENABLED: options.unifiedEnabled ? "true" : "false",
    WORKER_BRANCH_RETENTION_ENABLED: options.retentionEnabled ? "true" : "false" };
  const instance = new WorkspaceCoordinatorDO({ storage } as never, env as never);
  return { instance, restart: () => new WorkspaceCoordinatorDO({ storage } as never, env as never), storage, objects, metadata, customMetadata, r2, verificationState,
    analyticsPoints, runtimeResponseWasCancelled: () => runtimeResponseCancelled };
}

function testEtag(key: string, bytes: Uint8Array): string {
  let checksum = 2166136261;
  for (const byte of bytes) checksum = Math.imul(checksum ^ byte, 16777619) >>> 0;
  return `test-${checksum.toString(16)}-${key}`;
}

const scope = { tenantId: "tenant", spaceId: "space", projectId: "project", jurisdiction: "global" as const };
function liveEvidence(generation: number, overrides: Record<string, unknown> = {}) {
  return {
    authorized: true, authorizationId: "grant-live", authorizationEpoch: 1, residencyAllowed: true, residencyPolicyId: "residency-global",
    runtimeId: "runtime", runtimeType: "agent37-vm", templateId: "naelao-live", templateDigest: `sha256:${"a".repeat(64)}`, region: "us-east-1",
    liveMountReady: true, fuseReady: true, incrementalSyncReady: true, flushReady: true, reconnectGenerationCheck: true,
    authenticatedTransport: true, allocationId: `allocation-${generation}`, allocationGeneration: generation,
    billingReserved: true, billingReservationId: `billing-${generation}`, budgetReserved: true, budgetReservationId: `budget-${generation}`,
    runtimeAccountingReady: true, verifiedAt: Date.now(), ...overrides,
  };
}
interface InventorySummaryRecord {
  inventoryHash: string; pathHash: string; contentHash: string; sizeHash: string; mimeHash: string; executableHash: string;
  tombstoneHash: string; fileCount: number; tombstoneCount: number; totalBytes: number;
}
async function call(instance: WorkspaceCoordinatorDO, path: string, body?: unknown, method = body ? "POST" : "GET") {
  const headers = new Headers({ "x-naelao-tenant-id": "tenant", "x-naelao-internal-token": await mintInternalToken("secret", "tenant") });
  if (body) headers.set("content-type", "application/json");
  return instance.fetch(new Request(`https://workspace${path}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) }));
}

async function createMergeConflictCase(input: {
  path: string;
  base: string;
  worker: string | null;
  owner: string;
  contentType?: string;
  analytics?: boolean;
  analyticsFailure?: boolean;
}) {
  const { instance, objects, storage, analyticsPoints } = setup({ analytics: input.analytics, analyticsFailure: input.analyticsFailure });
  const baseBytes = new TextEncoder().encode(input.base);
  const baseHash = await sha256Hex(baseBytes);
  const baseKey = `workspace-v1/${scope.tenantId}/${scope.spaceId}/${scope.projectId}/${scope.jurisdiction}/content/${baseHash}`;
  objects.set(baseKey, baseBytes);
  await call(instance, "/v1/initialize", { scope, branch: "main", entries: [
    { path: input.path, sha256: baseHash, size: baseBytes.byteLength, executable: false, objectKey: baseKey,
      ...(input.contentType ? { contentType: input.contentType } : {}) },
  ] });
  await call(instance, "/v1/branch", { scope, sourceBranch: "main", branch: "runs/review-conflict" });
  const worker = await (await call(instance, "/v1/open", { scope, branch: "runs/review-conflict", actorId: "worker", runtimeId: "runtime-worker", allocationGeneration: 1 })).json() as { session: { id: string } };
  const owner = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "owner", runtimeId: "runtime-owner", allocationGeneration: 1 })).json() as { session: { id: string } };
  const workerCheckpoint = await call(instance, "/v1/checkpoint", { sessionId: worker.session.id, allocationGeneration: 1, fence: 0,
    baseRevision: 1, idempotencyKey: "worker-review-conflict", changes: [{ path: input.path, expectedHash: baseHash,
      contentBase64: input.worker === null ? null : btoa(input.worker), ...(input.contentType ? { contentType: input.contentType } : {}) }] });
  const ownerCheckpoint = await call(instance, "/v1/checkpoint", { sessionId: owner.session.id, allocationGeneration: 1, fence: 0,
    baseRevision: 1, idempotencyKey: "owner-review-conflict", changes: [{ path: input.path, expectedHash: baseHash,
      contentBase64: btoa(input.owner), ...(input.contentType ? { contentType: input.contentType } : {}) }] });
  expect(workerCheckpoint.status).toBe(200);
  expect(ownerCheckpoint.status).toBe(200);
  const merge = await call(instance, "/v1/merge", { sessionId: worker.session.id, targetBranch: "main", allocationGeneration: 1, fence: 0,
    idempotencyKey: "review-conflict-merge" });
  return { instance, merge, objects, storage, analyticsPoints };
}

describe("WorkspaceCoordinatorDO checked publication", () => {
  it("archives current committed branch heads, merge bases and referenced bytes, then restores idempotently", async () => {
    const source = setup();
    const bytes = new TextEncoder().encode("committed workspace bytes");
    const hash = await sha256Hex(bytes);
    const contentKey = `workspace-v1/${scope.tenantId}/${scope.spaceId}/${scope.projectId}/${scope.jurisdiction}/content/${hash}`;
    source.objects.set(contentKey, bytes);
    source.objects.set(`workspace-v1/${scope.tenantId}/${scope.spaceId}/${scope.projectId}/${scope.jurisdiction}/content/${"f".repeat(64)}`, new TextEncoder().encode("orphaned CAS object"));
    source.objects.set(`workspace-v1/${scope.tenantId}/${scope.spaceId}/${scope.projectId}/${scope.jurisdiction}/staging/uncommitted`, new TextEncoder().encode("staged bytes"));
    expect((await call(source.instance, "/v1/initialize", { scope, branch: "main", entries: [
      { path: "docs/committed.txt", sha256: hash, size: bytes.byteLength, executable: false, objectKey: contentKey },
    ] })).status).toBe(200);
    expect((await call(source.instance, "/v1/branch", { scope, sourceBranch: "main", branch: "runs/agent-a" })).status).toBe(200);
    const opened = await call(source.instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime", allocationGeneration: 1 });
    expect(opened.status).toBe(200); // Active sessions are not part of a committed snapshot.

    const exported = await call(source.instance, "/v1/archive/export", { scope });
    expect(exported.status).toBe(200);
    const archive = await exported.json() as { present: boolean; snapshot: { version: 1; scope: typeof scope; policyGeneration: number; branches: Array<{ head: { branch: string }; base: unknown }> }; objectReferences: Array<{ key: string }> };
    expect(archive.present).toBe(true);
    expect(archive.snapshot.branches.map(item => item.head.branch).sort()).toEqual(["main", "runs/agent-a"]);
    expect(archive.snapshot.branches.find(item => item.head.branch === "runs/agent-a")?.base).toEqual({ parentBranch: "main", revision: 1, manifestHash: expect.any(String) });
    expect(archive.objectReferences.map(ref => ref.key)).toContain(contentKey);
    expect(archive.objectReferences.some(ref => ref.key.includes("/staging/") || ref.key.endsWith("/" + "f".repeat(64)))).toBe(false);
    expect(JSON.stringify(archive.snapshot)).not.toContain("session:");

    const destination = setup();
    for (const ref of archive.objectReferences) destination.objects.set(ref.key, source.objects.get(ref.key)!.slice());
    const restored = await call(destination.instance, "/v1/archive/restore", { snapshot: archive.snapshot, restoreId: "restore.archive.1" });
    expect(restored.status).toBe(200);
    expect(await restored.json()).toMatchObject({ restored: true, replay: false, branchCount: 2 });
    expect(await destination.storage.get("workspace_read_policy")).toMatchObject({ mode: "coordinator" });
    expect(await (await call(destination.instance, "/v1/head?branch=runs%2Fagent-a")).json()).toMatchObject({
      head: { revision: 1 }, branchBase: { parentBranch: "main", revision: 1 },
    });
    const replay = await call(destination.instance, "/v1/archive/restore", { snapshot: archive.snapshot, restoreId: "restore.archive.1" });
    expect(await replay.json()).toMatchObject({ restored: true, replay: true, branchCount: 2 });

    const active = await call(destination.instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime", allocationGeneration: 2 });
    expect(active.status).toBe(200);
    const blocked = await call(destination.instance, "/v1/archive/restore", { snapshot: archive.snapshot, restoreId: "restore.archive.active" });
    expect(blocked.status).toBe(423);
    expect(await blocked.json()).toMatchObject({ error_code: "workspace_archive_active_sessions" });
  });

  it("keeps archive export behind the project erasure tombstone", async () => {
    const { instance } = setup();
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    expect((await call(instance, "/v1/erase/admission", { scope, confirm: true })).status).toBe(200);
    expect((await call(instance, "/v1/erase", { scope, confirm: true })).status).toBe(200);
    const exported = await call(instance, "/v1/archive/export", { scope });
    expect(exported.status).toBe(410);
    expect(await exported.json()).toMatchObject({ error_code: "workspace_erased" });
  });

  it("routes runtime-control calls to the scope-partitioned durable control object", async () => {
    let objectName = "";
    let routedRequest: Request | undefined;
    const fetcher = {
      async fetch(request: Request) { routedRequest = request; return Response.json({ accepted: true }); },
    } as unknown as Fetcher;
    const runtimeControlNamespace = {
      idFromName(name: string) { objectName = name; return "control-id"; },
      get(id: unknown) { expect(id).toBe("control-id"); return fetcher; },
    };
    const { instance } = setup({ runtimeControlNamespace });
    const coordinator = instance as unknown as {
      callLiveRuntimeControl(path: string, scope: typeof scope, body: Record<string, unknown>): Promise<Record<string, unknown> | null>;
    };
    await expect(coordinator.callLiveRuntimeControl("/internal/v1/checkpoint/ack", scope, { requestId: "ack-1" })).resolves.toEqual({ accepted: true });
    expect(objectName).toBe(await sha256Hex(new TextEncoder().encode("tenant/space/project/global")));
    expect(routedRequest?.url).toBe("https://live-runtime-control/internal/v1/checkpoint/ack");
    expect(routedRequest?.headers.get("x-naelao-tenant-id")).toBe(scope.tenantId);
    expect(await verifyInternalToken(routedRequest?.headers.get("x-naelao-internal-token") ?? undefined, scope.tenantId, "secret")).toBe(true);
    expect(await routedRequest?.json()).toMatchObject({ scope, requestId: "ack-1" });
  });

  it("records the runtime-control project tombstone before erasure cleanup completes", async () => {
    const controlValues = new Map<string, unknown>();
    let controlStorage: {
      get<T>(key: string): Promise<T | undefined>;
      put<T>(key: string, value: T): Promise<void>;
      transaction<T>(callback: (tx: typeof controlStorage) => Promise<T>): Promise<T>;
    };
    controlStorage = {
      async get<T>(key: string) { return controlValues.get(key) as T | undefined; },
      async put<T>(key: string, value: T) { controlValues.set(key, structuredClone(value)); },
      async transaction<T>(callback: (tx: typeof controlStorage) => Promise<T>) { return callback(controlStorage); },
    };
    const runtimeControl = new LiveRuntimeControlDO({ storage: controlStorage } as never, { PLATFORM_SECRET: "secret" } as never);
    const { instance } = setup({ runtimeControlNamespace: {
      idFromName() { return "project-control"; },
      get() { return runtimeControl as unknown as Fetcher; },
    } });
    expect((await call(instance, "/v1/erase/admission", { scope, confirm: true })).status).toBe(200);
    const response = await call(instance, "/v1/erase", { scope, confirm: true });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ erased: true, runtimeControlTombstoneRecorded: true, providerRuntimeDeletion: "tracked_separately" });
    expect(controlValues.get("erased")).toMatchObject({ scopeHash: await sha256Hex(new TextEncoder().encode(
      '{"jurisdiction":"global","projectId":"project","spaceId":"space","tenantId":"tenant"}',
    )) });
  });

  it("imports an existing project behind a durable barrier and retains a verified rollback alias", async () => {
    const { instance, objects, storage, metadata } = setup();
    const legacyKey = "spaces/space/projects/project/workspace/docs/legacy.md";
    objects.set(legacyKey, new TextEncoder().encode("existing project content"));
    metadata.set(legacyKey, { contentType: "text/markdown; charset=utf-8" });
    const migration = await call(instance, "/v1/migration/import", { scope, migrationId: "migration-existing-project" });
    expect(migration.status).toBe(201);
    expect(await migration.json()).toMatchObject({
      migration: { migrationId: "migration-existing-project", status: "verified", revision: 1 },
      rollbackAlias: { sourcePrefix: "spaces/space/projects/project/workspace/", verificationStatus: "verified", revision: 1 },
      fileCount: 1,
    });
    expect(storage.values.get("legacy_rollback_alias")).toMatchObject({ verificationStatus: "verified" });
    expect(await (await call(instance, "/v1/read?branch=main")).json()).toMatchObject({
      head: { revision: 1 }, entries: [{ path: "docs/legacy.md", size: 24, contentType: "text/markdown; charset=utf-8" }],
    });
    const entries = await (await call(instance, "/v1/read?branch=main")).json() as { entries: Array<{ objectKey: string }> };
    expect(metadata.get(entries.entries[0]!.objectKey)).toEqual({ contentType: "text/markdown; charset=utf-8" });
    expect(objects.has(legacyKey)).toBe(true);
    expect((await call(instance, "/v1/migration/import", { scope, migrationId: "migration-existing-project" })).status).toBe(200);
  });

  it("persists a complete shadow receipt and atomically switches the project to coordinator reads", async () => {
    const { instance, objects, metadata, customMetadata, storage } = setup({ unifiedEnabled: true });
    const legacyKey = "spaces/space/projects/project/workspace/bin/run.sh";
    objects.set(legacyKey, new TextEncoder().encode("#!/bin/sh\nexit 0\n"));
    metadata.set(legacyKey, { contentType: "text/x-shellscript" });
    customMetadata.set(legacyKey, { executable: "true" });
    const migrated = await call(instance, "/v1/migration/import", { scope, migrationId: "migration-cutover-clean" });
    expect(migrated.status).toBe(201);
    expect(await (await call(instance, "/v1/read-policy")).json()).toMatchObject({ mode: "shadow", generation: 0, migrationId: "migration-cutover-clean" });
    expect((await call(instance, "/v1/open", { scope, branch: "main", actorId: "worker", runtimeId: "run", allocationGeneration: 1 })).status).toBe(423);

    const response = await call(instance, "/v1/migration/cutover", { scope, migrationId: "migration-cutover-clean", rollbackWindowMs: 60 * 60_000 });
    expect(response.status).toBe(200);
    const result = await response.json() as { readPolicy: { mode: string; generation: number; receipt: { mismatchCount: number; readErrorCount: number; omittedPathCount: number; truncatedPages: number; branches: Record<string, { legacy: { pathHash: string; contentHash: string; sizeHash: string; mimeHash: string; executableHash: string; tombstoneCount: number }; manifest: { inventoryHash: string } }> } } };
    expect(result.readPolicy).toMatchObject({ mode: "coordinator", generation: 1, receipt: { mismatchCount: 0, readErrorCount: 0, omittedPathCount: 0, truncatedPages: 0 } });
    expect(result.readPolicy.receipt.branches.main.legacy).toMatchObject({ pathHash: expect.stringMatching(/^[a-f0-9]{64}$/), contentHash: expect.stringMatching(/^[a-f0-9]{64}$/), sizeHash: expect.stringMatching(/^[a-f0-9]{64}$/), mimeHash: expect.stringMatching(/^[a-f0-9]{64}$/), executableHash: expect.stringMatching(/^[a-f0-9]{64}$/), tombstoneCount: 0 });
    expect(result.readPolicy.receipt.branches.main.manifest.inventoryHash).toMatch(/^[a-f0-9]{64}$/);
    expect(result.readPolicy.receipt.branches.main.manifest.inventoryHash).toBe(result.readPolicy.receipt.branches.main.legacy.inventoryHash);
    expect(await storage.get("legacy_rollback_alias")).toMatchObject({ verificationStatus: "verified", rollbackExpiresAt: expect.any(String), cleanupStatus: "pending" });
    expect((await call(instance, "/v1/open", { scope, branch: "main", actorId: "worker", runtimeId: "run", allocationGeneration: 1 })).status).toBe(200);
  });

  it("keeps the reader in shadow mode when the bounded legacy comparison finds drift", async () => {
    const { instance, objects, storage } = setup({ unifiedEnabled: true });
    const legacyKey = "spaces/space/projects/project/workspace/docs/drift.md";
    objects.set(legacyKey, new TextEncoder().encode("before"));
    expect((await call(instance, "/v1/migration/import", { scope, migrationId: "migration-cutover-drift" })).status).toBe(201);
    objects.set(legacyKey, new TextEncoder().encode("after"));
    const response = await call(instance, "/v1/migration/cutover", { scope, migrationId: "migration-cutover-drift", rollbackWindowMs: 60 * 60_000 });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error_code: "workspace_migration_dual_read_mismatch", attempt: { mismatchClass: "inventory_mismatch", mismatchCount: 1, readErrorCount: 0, omittedPathCount: 0, truncatedPages: 0 } });
    expect(await storage.get("workspace_read_policy")).toMatchObject({ mode: "shadow" });
    expect((await call(instance, "/v1/open", { scope, branch: "main", actorId: "worker", runtimeId: "run", allocationGeneration: 1 })).status).toBe(423);
  });

  it("keeps cutover behind the existing global workspace gate", async () => {
    const { instance, objects, storage } = setup();
    objects.set("spaces/space/projects/project/workspace/docs/readme.md", new TextEncoder().encode("source"));
    expect((await call(instance, "/v1/migration/import", { scope, migrationId: "migration-global-gate" })).status).toBe(201);
    const cutover = await call(instance, "/v1/migration/cutover", { scope, migrationId: "migration-global-gate", rollbackWindowMs: 60 * 60_000 });
    expect(cutover.status).toBe(423);
    expect(await cutover.json()).toMatchObject({ error_code: "workspace_global_kill_switch_active" });
    expect(await storage.get("workspace_read_policy")).toMatchObject({ mode: "shadow" });
  });

  it("repairs shadow drift from the mutation-barrier legacy snapshot and requires a clean pass before cutover", async () => {
    const { instance, objects, storage } = setup({ unifiedEnabled: true });
    const legacyKey = "spaces/space/projects/project/workspace/docs/drift.md";
    objects.set(legacyKey, new TextEncoder().encode("before"));
    expect((await call(instance, "/v1/migration/import", { scope, migrationId: "migration-repair-drift" })).status).toBe(201);
    objects.set(legacyKey, new TextEncoder().encode("after"));
    expect((await call(instance, "/v1/migration/cutover", { scope, migrationId: "migration-repair-drift", rollbackWindowMs: 60 * 60_000 })).status).toBe(409);
    const repaired = await call(instance, "/v1/migration/repair", { scope, migrationId: "migration-repair-drift" });
    expect(repaired.status).toBe(200);
    expect(await repaired.json()).toMatchObject({ repair: { migrationId: "migration-repair-drift", repairedBranchCount: 1, status: "verified" } });
    expect(await storage.get("workspace_migration_repair_receipt")).toMatchObject({ repairedBranchCount: 1, status: "verified" });
    expect((await call(instance, "/v1/migration/cutover", { scope, migrationId: "migration-repair-drift", rollbackWindowMs: 60 * 60_000 })).status).toBe(200);
    const read = await call(instance, "/v1/read?branch=main&path=docs%2Fdrift.md");
    expect(await read.json()).toMatchObject({ entries: [{ sha256: await sha256Hex(new TextEncoder().encode("after")) }] });
  });

  it("includes branch overlay tombstones and retries alias cleanup after a lost delete response", async () => {
    const { instance, objects, metadata, customMetadata, storage, r2 } = setup({ unifiedEnabled: true });
    const prefix = "spaces/space/projects/project/workspace/";
    objects.set("tenants/tenant/provider-connections/shared", new TextEncoder().encode("shared connection"));
    const mainFile = `${prefix}docs/main.md`;
    objects.set(mainFile, new TextEncoder().encode("main"));
    metadata.set(mainFile, { contentType: "text/markdown; charset=utf-8" });
    const deleted = `${prefix}branches/workers/worker-a/docs/main.md`;
    objects.set(deleted, new Uint8Array());
    customMetadata.set(deleted, { deleted: "true" });
    const branchFile = `${prefix}branches/workers/worker-a/bin/agent.sh`;
    objects.set(branchFile, new TextEncoder().encode("agent"));
    metadata.set(branchFile, { contentType: "text/x-shellscript" });
    customMetadata.set(branchFile, { executable: "true" });
    expect((await call(instance, "/v1/migration/import", { scope, migrationId: "migration-cutover-branch", branchNames: ["workers/worker-a"] })).status).toBe(201);
    const cutover = await call(instance, "/v1/migration/cutover", { scope, migrationId: "migration-cutover-branch", rollbackWindowMs: 60 * 60_000 });
    expect(cutover.status).toBe(200);
    const body = await cutover.json() as { receipt: {
      mismatchCount: number; readErrorCount: number; omittedPathCount: number; truncatedPages: number;
      branches: Record<string, { legacy: InventorySummaryRecord; manifest: InventorySummaryRecord }>;
    } };
    expect(body.receipt).toMatchObject({ mismatchCount: 0, readErrorCount: 0, omittedPathCount: 0, truncatedPages: 0 });
    const verifyDimensions = (summary: InventorySummaryRecord) => {
      expect(summary).toMatchObject({
        inventoryHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        pathHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        sizeHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        mimeHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        executableHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        tombstoneHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      });
    };
    const mainReceipt = body.receipt.branches.main!;
    const branchReceipt = body.receipt.branches["workers/worker-a"]!;
    for (const summary of [mainReceipt.legacy, mainReceipt.manifest, branchReceipt.legacy, branchReceipt.manifest]) verifyDimensions(summary);
    for (const key of ["inventoryHash", "pathHash", "contentHash", "sizeHash", "mimeHash", "executableHash", "fileCount", "totalBytes"] as const) {
      expect(mainReceipt.legacy[key]).toBe(mainReceipt.manifest[key]);
      expect(branchReceipt.legacy[key]).toBe(branchReceipt.manifest[key]);
    }
    expect(mainReceipt.legacy).toMatchObject({ fileCount: 1, totalBytes: 4, tombstoneCount: 0 });
    expect(branchReceipt.legacy).toMatchObject({ fileCount: 1, totalBytes: 5, tombstoneCount: 1 });
    expect(branchReceipt.legacy.tombstoneHash).toMatch(/^[a-f0-9]{64}$/);
    expect(branchReceipt.manifest.tombstoneCount).toBe(0);
    expect((await call(instance, "/v1/migration/retire-alias", { scope, migrationId: "migration-cutover-branch" })).status).toBe(423);
    const expired = new Date(Date.now() - 1000).toISOString();
    const policyBeforeExpiry = await storage.get("workspace_read_policy") as Record<string, unknown>;
    const receiptBeforeExpiry = policyBeforeExpiry.receipt as Record<string, unknown>;
    const expiredPolicy = { ...policyBeforeExpiry, rollbackExpiresAt: expired,
      receipt: { ...receiptBeforeExpiry, verifiedAt: new Date(Date.parse(expired) - 1000).toISOString() } };
    const expiredAlias = { ...await storage.get("legacy_rollback_alias") as Record<string, unknown>, rollbackExpiresAt: expired };
    await storage.put("workspace_read_policy", expiredPolicy);
    await storage.put("legacy_rollback_alias", expiredAlias);
    const policyWithReadError = { ...expiredPolicy, receipt: { ...(expiredPolicy.receipt as Record<string, unknown>), readErrorCount: 1 } };
    await storage.put("workspace_read_policy", policyWithReadError);
    expect((await call(instance, "/v1/migration/retire-alias", { scope, migrationId: "migration-cutover-branch" })).status).toBe(423);
    await storage.put("workspace_read_policy", expiredPolicy);
    await storage.put("legacy_rollback_alias", { ...expiredAlias, rollbackExpiresAt: new Date(Date.now() + 60_000).toISOString() });
    expect((await call(instance, "/v1/migration/retire-alias", { scope, migrationId: "migration-cutover-branch" })).status).toBe(423);
    await storage.put("legacy_rollback_alias", expiredAlias);
    const badReceipt = { ...expiredPolicy, receipt: { ...(expiredPolicy.receipt as Record<string, unknown>), branches: {
      ...((expiredPolicy.receipt as Record<string, unknown>).branches as Record<string, unknown>),
      main: { ...(((((expiredPolicy.receipt as Record<string, unknown>).branches as Record<string, unknown>).main) as Record<string, unknown>)), manifestHash: "0".repeat(64) },
    } } };
    await storage.put("workspace_read_policy", badReceipt);
    expect((await call(instance, "/v1/migration/retire-alias", { scope, migrationId: "migration-cutover-branch" })).status).toBe(409);
    await storage.put("workspace_read_policy", expiredPolicy);
    const originalDelete = r2.delete;
    let loseFirstResponse = true;
    r2.delete = async (...args: never[]) => {
      await originalDelete(...args);
      if (loseFirstResponse) { loseFirstResponse = false; throw new Error("simulated lost R2 delete response"); }
      return undefined;
    };
    const failed = await call(instance, "/v1/migration/retire-alias", { scope, migrationId: "migration-cutover-branch" });
    expect(failed.status).toBe(503);
    const retired = await call(instance, "/v1/migration/retire-alias", { scope, migrationId: "migration-cutover-branch" });
    expect(retired.status).toBe(200);
    expect(await storage.get("legacy_rollback_alias")).toBeUndefined();
    expect(objects.has(`${prefix}docs/main.md`)).toBe(false);
    expect(objects.has("tenants/tenant/provider-connections/shared")).toBe(true);
    expect(await storage.get("workspace_read_policy")).toMatchObject({ mode: "coordinator", rollbackExpiresAt: expired });
    expect(await (await call(instance, "/v1/migration/retire-alias", { scope, migrationId: "migration-cutover-branch" })).json()).toMatchObject({ replay: true, cleanup: { migrationId: "migration-cutover-branch" } });
  });

  it("serves bounded file history and retained manifest revisions for checked restore", async () => {
    const { instance, objects } = setup();
    const original = new TextEncoder().encode("first version");
    const originalHash = await sha256Hex(original);
    const originalKey = `workspace-v1/tenant/space/project/global/content/${originalHash}`;
    objects.set(originalKey, original);
    const initialized = await call(instance, "/v1/initialize", { scope, branch: "main", entries: [
      { path: "docs/history.txt", sha256: originalHash, size: original.byteLength, executable: false, objectKey: originalKey, contentType: "text/plain; charset=utf-8" },
    ] });
    expect(initialized.status).toBe(200);
    const opened = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime", allocationGeneration: 1 })).json() as { session: { id: string; fence: number } };
    const latest = new TextEncoder().encode("second version");
    const updated = await call(instance, "/v1/checkpoint", {
      sessionId: opened.session.id, runtimeId: "runtime", allocationGeneration: 1, fence: opened.session.fence,
      baseRevision: 1, idempotencyKey: "history-update", changes: [{ path: "docs/history.txt", expectedHash: originalHash,
        contentBase64: btoa(String.fromCharCode(...latest)), contentType: "text/plain; charset=utf-8" }],
    });
    expect(updated.status).toBe(200);
    const history = await call(instance, "/v1/history?branch=main&path=docs%2Fhistory.txt&limit=100");
    expect(await history.json()).toMatchObject({ headRevision: 2, cursor: 2, hasMore: false, versions: [
      { revision: 1, sha256: originalHash, size: original.byteLength, deleted: false },
      { revision: 2, sha256: await sha256Hex(latest), size: latest.byteLength, deleted: false },
    ] });
    const historical = await call(instance, "/v1/read?branch=main&revision=1&path=docs%2Fhistory.txt");
    expect(await historical.json()).toMatchObject({ head: { revision: 1 }, entries: [{ path: "docs/history.txt", sha256: originalHash, contentType: "text/plain; charset=utf-8" }] });
  });

  it("refuses to migrate a scope that conflicts with the coordinator identity", async () => {
    const { instance, storage } = setup();
    const initialized = await call(instance, "/v1/initialize", { scope: { ...scope, projectId: "another-project" }, branch: "main", entries: [] });
    expect(initialized.status).toBe(200);
    const migrated = await call(instance, "/v1/migration/import", { scope, migrationId: "migration-scope-conflict" });
    expect(migrated.status).toBe(403);
    expect(await storage.get("project_migration")).toBeUndefined();
  });

  it("holds the migration barrier after a source verification failure", async () => {
    const { instance, objects, storage } = setup();
    objects.set("spaces/space/projects/project/workspace/../escape", new TextEncoder().encode("bad"));
    const migrated = await call(instance, "/v1/migration/import", { scope, migrationId: "migration-bad-source" });
    expect(migrated.status).toBe(503);
    expect(await migrated.json()).toMatchObject({ migration: { status: "failed" } });
    expect((await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime", allocationGeneration: 1 })).status).toBe(423);
    expect(await (await call(instance, "/v1/migration/status")).json()).toMatchObject({ migration: { status: "failed" }, rollbackAlias: { verificationStatus: "pending" } });
    objects.delete("spaces/space/projects/project/workspace/../escape");
    objects.set("spaces/space/projects/project/workspace/docs/repaired.md", new TextEncoder().encode("repaired source"));
    const retry = await call(instance, "/v1/migration/import", { scope, migrationId: "migration-bad-source" });
    expect(retry.status).toBe(201);
    expect(await storage.get("project_migration")).toMatchObject({ status: "verified", revision: 1 });
    expect(await storage.get("legacy_rollback_alias")).toMatchObject({ verificationStatus: "verified", revision: 1 });
  });

  it("requires an explicit legacy branch inventory and imports checked branch overlays with tombstones", async () => {
    const { instance, objects, storage, customMetadata } = setup();
    objects.set("spaces/space/projects/project/workspace/docs/main.md", new TextEncoder().encode("main"));
    objects.set("spaces/space/projects/project/workspace/shared/inherited.md", new TextEncoder().encode("inherited"));
    objects.set("spaces/space/projects/project/workspace/branches/workers/worker-a/output.md", new TextEncoder().encode("worker"));
    const tombstone = "spaces/space/projects/project/workspace/branches/workers/worker-a/docs/main.md";
    objects.set(tombstone, new Uint8Array());
    customMetadata.set(tombstone, { deleted: "true", sha256: "deleted" });
    const response = await call(instance, "/v1/migration/import", { scope, migrationId: "migration-with-branches" });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error_code: "workspace_migration_branch_inventory_required", migration: { status: "failed", errorCode: "workspace_migration_branch_inventory_required" } });
    expect(await storage.get("head:main")).toBeUndefined();
    expect((await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime", allocationGeneration: 1 })).status).toBe(423);
    const retry = await call(instance, "/v1/migration/import", { scope, migrationId: "migration-with-branches", branchNames: ["workers/worker-a"] });
    expect(retry.status).toBe(201);
    expect(await retry.json()).toMatchObject({ migration: { status: "verified", branchNames: ["workers/worker-a"] }, branchCount: 1 });
    const branch = await call(instance, "/v1/read?branch=workers%2Fworker-a");
    const branchBody = await branch.json() as { entries: Array<{ path: string }> };
    expect(branchBody.entries.map(entry => entry.path)).toEqual(["output.md", "shared/inherited.md"]);
    expect(await (await call(instance, "/v1/head?branch=workers%2Fworker-a")).json()).toMatchObject({ branchBase: { parentBranch: "main", revision: 1 } });
  });

  it("restores retained main and branch snapshots through checked publication and resumes after partial restore", async () => {
    const { instance, objects, customMetadata, r2 } = setup({ unifiedEnabled: true });
    const mainPath = "spaces/space/projects/project/workspace/docs/main.md";
    const overlayPath = "spaces/space/projects/project/workspace/branches/workers/worker-a/output.md";
    const tombstonePath = "spaces/space/projects/project/workspace/branches/workers/worker-a/docs/main.md";
    const mainBytes = new TextEncoder().encode("original main");
    const branchBytes = new TextEncoder().encode("original branch overlay");
    objects.set(mainPath, mainBytes);
    objects.set(overlayPath, branchBytes);
    objects.set(tombstonePath, new Uint8Array());
    customMetadata.set(tombstonePath, { deleted: "true", sha256: "deleted" });
    const migrated = await call(instance, "/v1/migration/import", { scope, migrationId: "migration-rollback-test", branchNames: ["workers/worker-a"] });
    expect(migrated.status).toBe(201);
    expect((await call(instance, "/v1/migration/cutover", { scope, migrationId: "migration-rollback-test", rollbackWindowMs: 60 * 60_000 })).status).toBe(200);
    const migratedBranch = await (await call(instance, "/v1/read?branch=workers%2Fworker-a")).json() as { entries: Array<{ path: string; objectKey: string }> };
    const branchContentKey = migratedBranch.entries.find(entry => entry.path === "output.md")!.objectKey;

    const updateBranch = async (branch: string, path: string, oldBytes: Uint8Array, nextBytes: Uint8Array, key: string) => {
      const oldHash = await sha256Hex(oldBytes);
      const { session } = await (await call(instance, "/v1/open", { scope, branch, actorId: "test-user", runtimeId: `runtime-${key}`, allocationGeneration: 1 })).json() as { session: { id: string; fence: number } };
      const publication = await call(instance, "/v1/checkpoint", { sessionId: session.id, runtimeId: `runtime-${key}`, allocationGeneration: 1,
        fence: session.fence, baseRevision: (await (await call(instance, `/v1/head?branch=${encodeURIComponent(branch)}`)).json() as { head: { revision: number } }).head.revision,
        idempotencyKey: key, changes: [{ path, expectedHash: oldHash, contentBase64: btoa(String.fromCharCode(...nextBytes)) }] });
      expect(publication.status).toBe(200);
    };
    await updateBranch("main", "docs/main.md", mainBytes, new TextEncoder().encode("changed main"), "edit-main-before-rollback");
    await updateBranch("workers/worker-a", "output.md", branchBytes, new TextEncoder().encode("changed branch"), "edit-branch-before-rollback");

    const before = await (await call(instance, "/v1/migration/status")).json() as { currentHeads: Record<string, { revision: number; manifestHash: string }> };
    const originalGet = r2.get;
    r2.get = async (...args: never[]) => String(args[0]) === branchContentKey ? null : await originalGet(...args) as never;
    const interrupted = await call(instance, "/v1/migration/restore", { scope, confirm: true, restoreId: "rollback-test-1", expectedHeads: before.currentHeads });
    expect(interrupted.status).toBe(503);
    expect(await interrupted.json()).toMatchObject({ error_code: "workspace_migration_restore_retry_required", restore: { status: "restoring", completedBranches: ["main"] } });
    expect((await call(instance, "/v1/read?branch=main")).status).toBe(423);

    r2.get = originalGet;
    const resumed = await call(instance, "/v1/migration/restore", { scope, confirm: true, restoreId: "rollback-test-1" });
    expect(resumed.status).toBe(200);
    expect(await resumed.json()).toMatchObject({ restore: { status: "verified", completedBranches: ["main", "workers/worker-a"] } });
    expect(await (await call(instance, "/v1/migration/status")).json()).toMatchObject({ migration: { status: "verified" }, restore: { status: "verified" } });
    const mainAfter = await (await call(instance, "/v1/read?branch=main")).json() as { entries: Array<{ path: string; sha256: string }> };
    expect(mainAfter.entries).toMatchObject([{ path: "docs/main.md", sha256: await sha256Hex(mainBytes) }]);
    expect(mainAfter.entries).toHaveLength(1);
    const branchAfter = await (await call(instance, "/v1/read?branch=workers%2Fworker-a")).json() as { entries: Array<{ path: string; sha256: string }> };
    expect(branchAfter.entries.map(entry => entry.path)).toEqual(["output.md"]);
    expect(branchAfter.entries[0]!.sha256).toBe(await sha256Hex(branchBytes));
  });

  it("restores a retained canonical revision after the legacy alias has been retired", async () => {
    const { instance, objects, storage } = setup({ unifiedEnabled: true });
    const legacyKey = "spaces/space/projects/project/workspace/docs/restore.md";
    const original = new TextEncoder().encode("retained canonical version");
    objects.set(legacyKey, original);
    expect((await call(instance, "/v1/migration/import", { scope, migrationId: "migration-retire-restore" })).status).toBe(201);
    expect((await call(instance, "/v1/migration/cutover", { scope, migrationId: "migration-retire-restore", rollbackWindowMs: 60 * 60_000 })).status).toBe(200);

    const policy = await storage.get("workspace_read_policy") as Record<string, unknown>;
    const receipt = policy.receipt as Record<string, unknown>;
    const expiry = new Date(Date.now() - 2_000).toISOString();
    await storage.put("workspace_read_policy", { ...policy, rollbackExpiresAt: expiry,
      receipt: { ...receipt, verifiedAt: new Date(Date.parse(expiry) - 1_000).toISOString() } });
    const alias = await storage.get("legacy_rollback_alias") as Record<string, unknown>;
    await storage.put("legacy_rollback_alias", { ...alias, rollbackExpiresAt: expiry });
    expect((await call(instance, "/v1/migration/retire-alias", { scope, migrationId: "migration-retire-restore" })).status).toBe(200);
    expect(await storage.get("legacy_rollback_alias")).toBeUndefined();

    const { session } = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "editor", runtimeId: "runtime-restore", allocationGeneration: 1 })).json() as { session: { id: string; fence: number } };
    const changed = new TextEncoder().encode("new current version");
    const headBefore = await (await call(instance, "/v1/head?branch=main")).json() as { head: { revision: number; manifestHash: string } };
    expect((await call(instance, "/v1/checkpoint", { sessionId: session.id, runtimeId: "runtime-restore", allocationGeneration: 1,
      fence: session.fence, baseRevision: headBefore.head.revision, idempotencyKey: "post-alias-edit",
      changes: [{ path: "docs/restore.md", expectedHash: await sha256Hex(original), contentBase64: btoa(String.fromCharCode(...changed)) }] })).status).toBe(200);
    const current = await (await call(instance, "/v1/head?branch=main")).json() as { head: { revision: number; manifestHash: string } };
    const restored = await call(instance, "/v1/revision-restore", { scope, branch: "main", targetRevision: 1, restoreId: "after-alias-retired",
      expectedHead: { revision: current.head.revision, manifestHash: current.head.manifestHash }, confirm: true });
    expect(restored.status).toBe(200);
    expect(await restored.json()).toMatchObject({ restore: { status: "verified", targetRevision: 1 }, replay: false });
    const read = await (await call(instance, "/v1/read?branch=main")).json() as { entries: Array<{ path: string; sha256: string }> };
    expect(read.entries).toMatchObject([{ path: "docs/restore.md", sha256: await sha256Hex(original) }]);
    expect(await storage.get("legacy_rollback_alias")).toBeUndefined();
    expect((await call(instance, "/v1/read?branch=main")).status).toBe(200);
    expect(await (await call(instance, "/v1/revision-restore", { scope, branch: "main", targetRevision: 1,
      restoreId: "after-alias-retired", confirm: true })).json()).toMatchObject({ replay: true, restore: { status: "verified" } });
  });

  it("schedules bounded maintenance and records retryable failures", async () => {
    const { instance, storage, r2 } = setup();
    const initialized = await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    expect(initialized.status).toBe(200);
    expect(storage.alarmAt).not.toBeNull();

    const originalList = r2.list;
    r2.list = async (..._args: never[]) => { throw new Error("simulated R2 list failure"); };
    await instance.alarm();
    expect(await storage.get("workspace_gc_status")).toMatchObject({ status: "failed", failures: 1, error: expect.stringContaining("content:") });
    expect(await (await call(instance, "/v1/gc/status")).json()).toMatchObject({ status: "failed", failures: 1 });
    expect(storage.alarmAt).toBeGreaterThan(Date.now());

    r2.list = originalList;
    for (let attempts = 0; attempts < 15 && (await storage.get<{ status: string }>("workspace_gc_status"))?.status !== "complete"; attempts++) await instance.alarm();
    expect(await storage.get("workspace_gc_status")).toMatchObject({ status: "complete", failures: 0 });
    expect(storage.values.has("content_gc_backfill_complete")).toBe(true);
  });

  it("fails closed and retries when an R2 continuation cursor stops advancing", async () => {
    const { instance, storage, r2: bucket } = setup();
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const r2 = bucket as unknown as R2Bucket;
    const originalList = r2.list.bind(r2);
    const stuckCursor = `opaque:${btoa("stalled-manifest-key")}`;
    vi.spyOn(r2, "list").mockImplementation(async (options) => {
      const page = await originalList(options);
      if (options.prefix?.includes("/manifests/")) return { ...page, truncated: true, cursor: stuckCursor };
      return page;
    });
    expect((await call(instance, "/v1/gc/content", {})).status).toBe(200);
    await instance.alarm();
    expect(await storage.get("workspace_gc_status")).toMatchObject({ status: "failed", error: expect.stringContaining("cursor_stalled") });
    expect(storage.alarmAt).toBeGreaterThan(Date.now());
    expect(storage.values.has("content_gc")).toBe(false);
  });

  it("defaults sessions to checked handoff and publishes a complete revision with an idempotent receipt", async () => {
    const { instance, objects } = setup();
    const first = new TextEncoder().encode("one");
    const firstHash = "7692c3ad3540bb803c020b3aee66cd8887123234ea0c6e7143c0add73ff431ed";
    const contentKey = `workspace-v1/tenant/space/project/global/content/${firstHash}`;
    objects.set(contentKey, first);
    const initialized = await call(instance, "/v1/initialize", { scope, branch: "main", entries: [{ path: "src/a.txt", sha256: firstHash, size: 3, executable: false, objectKey: contentKey }] });
    expect(initialized.status).toBe(200);
    const opened = await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime", allocationGeneration: 1 });
    const { session } = await opened.json() as { session: { id: string; mode: string; fence: number } };
    expect(session.mode).toBe("checked_handoff");
    const changes = [{ path: "src/a.txt", expectedHash: firstHash, contentBase64: btoa("two") }];
    const checkpoint = await call(instance, "/v1/checkpoint", { sessionId: session.id, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "checkpoint-1", changes });
    expect(checkpoint.status).toBe(200);
    const checkpointBody = await checkpoint.json() as { publication: { revision: number; status: string } };
    const receipt = checkpointBody;
    expect(receipt.publication).toMatchObject({ revision: 2, status: "published" });
    const replay = await call(instance, "/v1/checkpoint", { sessionId: session.id, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "checkpoint-1", changes });
    expect(await replay.json()).toEqual(checkpointBody);
    const changedReplay = await call(instance, "/v1/checkpoint", { sessionId: session.id, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "checkpoint-1", changes: [{ path: "src/a.txt", expectedHash: firstHash, contentBase64: btoa("different") }] });
    expect(await changedReplay.json()).toMatchObject({ error_code: "idempotency_conflict" });
    const read = await call(instance, "/v1/read?branch=main");
    expect(await read.json()).toMatchObject({ head: { revision: 2 }, entries: [{ path: "src/a.txt", size: 3, contentType: "text/plain; charset=utf-8" }] });
    const revisionChanges = await call(instance, "/v1/changes?branch=main&afterRevision=1");
    expect(await revisionChanges.json()).toMatchObject({ cursor: 2, resetRequired: false, revisions: [{ revision: 2, changedPaths: ["src/a.txt"] }] });
    expect(await (await call(instance, "/v1/subscriptions/ack", { branch: "main", subscriberId: "project-ui", revision: 2 })).json()).toMatchObject({ revision: 2 });
    expect(await (await call(instance, "/v1/subscriptions/ack", { branch: "main", subscriberId: "project-ui", revision: 1 })).json()).toMatchObject({ revision: 2 });
    expect((await call(instance, "/v1/changes?branch=main&afterRevision=3")).status).toBe(409);
  });

  it("preserves canonical MIME when a VFS write updates a file and defaults unknown new files safely", async () => {
    const { instance, objects } = setup();
    const initialBytes = new TextEncoder().encode("id,name\n1,Naelao");
    const initialHash = await sha256Hex(initialBytes);
    const initialKey = `workspace-v1/${scope.tenantId}/${scope.spaceId}/${scope.projectId}/${scope.jurisdiction}/content/${initialHash}`;
    objects.set(initialKey, initialBytes);
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [{ path: "data.csv", sha256: initialHash, size: initialBytes.length,
      executable: false, objectKey: initialKey, contentType: "text/csv; charset=utf-8" }] });
    const { session } = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime", allocationGeneration: 1 })).json() as { session: { id: string } };
    const updated = btoa("id,name\n2,Naelao");
    const publication = await call(instance, "/v1/checkpoint", { sessionId: session.id, allocationGeneration: 1, fence: 0, baseRevision: 1,
      idempotencyKey: "mime-vfs-write", changes: [
        { path: "data.csv", expectedHash: initialHash, contentBase64: updated },
        { path: "opaque.bin", expectedHash: null, contentBase64: btoa("bytes") },
      ] });
    expect(publication.status).toBe(200);
    expect(await (await call(instance, "/v1/read?branch=main")).json()).toMatchObject({ entries: [
      { path: "data.csv", contentType: "text/csv; charset=utf-8" },
      { path: "opaque.bin", contentType: "application/octet-stream" },
    ] });
  });

  it("supports validated prefix-filtered manifest reads for bounded scoped clients", async () => {
    const { instance, objects } = setup();
    const files = ["uploads/session-a/brief.txt", "uploads/session-b/other.txt", "docs/readme.md"];
    const entries = await Promise.all(files.map(async (path) => {
      const bytes = new TextEncoder().encode(path);
      const sha256 = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(value => value.toString(16).padStart(2, "0")).join("");
      const objectKey = `workspace-v1/tenant/space/project/global/content/${sha256}`;
      objects.set(objectKey, bytes);
      return { path, sha256, size: bytes.byteLength, executable: false, objectKey };
    }));
    await call(instance, "/v1/initialize", { scope, branch: "main", entries });
    const selected = await call(instance, "/v1/read?branch=main&prefix=uploads%2Fsession-a");
    expect(await selected.json()).toMatchObject({ entries: [{ path: "uploads/session-a/brief.txt" }] });
    expect((await call(instance, "/v1/read?branch=main&prefix=../outside")).status).toBe(400);
  });

  it("serves a generation-fenced immutable session snapshot and verified file bytes", async () => {
    const { instance, objects } = setup();
    const bytes = new TextEncoder().encode("snapshot bytes");
    const hash = "" + [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const objectKey = `workspace-v1/tenant/space/project/global/content/${hash}`;
    objects.set(objectKey, bytes);
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [{ path: "src/file.txt", sha256: hash, size: bytes.byteLength, executable: false, objectKey }] });
    const opened = await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime", allocationGeneration: 9 });
    const { session } = await opened.json() as { session: { id: string; fence: number } };
    const query = `sessionId=${session.id}&runtimeId=runtime&allocationGeneration=9&fence=${session.fence}`;
    expect(await (await call(instance, `/v1/session-snapshot?${query}`)).json()).toMatchObject({ session: { baseRevision: 1, allocationGeneration: 9 }, entries: [{ path: "src/file.txt", sha256: hash }] });
    const content = await call(instance, `/v1/session-content?${query}&path=src%2Ffile.txt`);
    expect(content.status).toBe(200);
    expect(content.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(content.headers.get("x-content-sha256")).toBe(hash);
    expect(new TextDecoder().decode(await content.arrayBuffer())).toBe("snapshot bytes");
    expect((await call(instance, `/v1/session-snapshot?sessionId=${session.id}&runtimeId=some-other-computer&allocationGeneration=9&fence=${session.fence}`)).status).toBe(403);
    expect((await call(instance, `/v1/session-content?sessionId=${session.id}&runtimeId=runtime&allocationGeneration=8&fence=${session.fence}&path=src%2Ffile.txt`)).status).toBe(409);
    expect((await call(instance, `/v1/session-content?${query}&path=../outside`)).status).toBe(400);
  });

  it("preserves all files and the current head when one expected hash conflicts", async () => {
    const { instance, objects } = setup();
    const bytes = new TextEncoder().encode("base");
    const hash = "cae662172fd450bb0cd710a769079c05bfc5d8e35efa6576edc7d0377afdd4a2";
    const key = `workspace-v1/tenant/space/project/global/content/${hash}`;
    objects.set(key, bytes);
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [{ path: "a.txt", sha256: hash, size: 4, executable: false, objectKey: key }] });
    const { session } = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime", allocationGeneration: 1 })).json() as { session: { id: string } };
    const response = await call(instance, "/v1/checkpoint", { sessionId: session.id, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "conflicted-checkpoint", changes: [
      { path: "a.txt", expectedHash: null, contentBase64: btoa("new") },
      { path: "b.txt", expectedHash: null, contentBase64: btoa("new") },
    ] });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ publication: { status: "conflicted", appliedPaths: [], conflicts: [{ path: "a.txt", actualHash: hash }] } });
    expect(await (await call(instance, "/v1/head?branch=main")).json()).toMatchObject({ head: { revision: 1 } });
  });

  it("persists staged bytes outside DO metadata and publishes them by stage receipt", async () => {
    const { instance, restart, objects } = setup();
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const { session } = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime", allocationGeneration: 3 })).json() as { session: { id: string; fence: number } };
    const changes = [{ path: "src/staged.bin", expectedHash: null, contentBase64: btoa("recoverable bytes") }];
    const stage = await call(instance, "/v1/stage", { sessionId: session.id, stageId: "stage-1", allocationGeneration: 3, fence: 0, changes });
    expect(stage.status).toBe(200);
    const stageResult = await stage.json() as { status: string; changeSetHash: string };
    expect(stageResult.status).toBe("staged");
    expect(await (await call(instance, "/v1/stage", { sessionId: session.id, stageId: "stage-1", allocationGeneration: 3, fence: 0, changes })).json()).toMatchObject({ stageId: "stage-1", status: "staged", changeSetHash: stageResult.changeSetHash });
    expect([...objects.keys()].some(key => key.includes("/staging/") && key.includes(session.id))).toBe(true);
    expect((await call(instance, "/v1/stage", { sessionId: session.id, stageId: "stage-1", allocationGeneration: 3, fence: 0, changes: [{ ...changes[0], contentBase64: btoa("changed bytes") }] })).status).toBe(409);
    const recoveredCoordinator = restart();
    const published = await call(recoveredCoordinator, "/v1/checkpoint", { sessionId: session.id, allocationGeneration: 3, fence: 0, baseRevision: 1, idempotencyKey: "stage-checkpoint", stageId: "stage-1" });
    expect(await published.json()).toMatchObject({ publication: { status: "published", revision: 2, appliedPaths: ["src/staged.bin"] } });
    const read = await call(recoveredCoordinator, "/v1/read?branch=main");
    expect(await read.json()).toMatchObject({ head: { revision: 2 }, entries: [{ path: "src/staged.bin" }] });
  });

  it("preserves canonical MIME metadata and accepts files above the old session upload cap", async () => {
    const { instance, metadata } = setup();
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const { session } = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime", allocationGeneration: 1 })).json() as { session: { id: string; fence: number } };
    const bytes = new Uint8Array(1024 * 1024).fill(0x61);
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    const staged = await call(instance, "/v1/stage", { sessionId: session.id, stageId: "mime-large-stage", allocationGeneration: 1, fence: session.fence,
      changes: [{ path: "uploads/large.bin", expectedHash: null, contentBase64: btoa(binary), contentType: "application/octet-stream" }] });
    expect(staged.status).toBe(200);
    const checkpoint = await call(instance, "/v1/checkpoint", { sessionId: session.id, runtimeId: "runtime", allocationGeneration: 1, fence: session.fence,
      baseRevision: 1, idempotencyKey: "mime-large-checkpoint", stageId: "mime-large-stage" });
    expect(checkpoint.status).toBe(200);
    const manifest = await call(instance, "/v1/read?branch=main");
    const manifestResult = await manifest.json() as { head: { revision: number }; entries: Array<{ path: string; objectKey: string; size: number; contentType?: string }> };
    expect(manifestResult).toMatchObject({ entries: [{ path: "uploads/large.bin", size: 1024 * 1024, contentType: "application/octet-stream" }] });
    expect((await call(instance, `/v1/head?branch=main`)).status).toBe(200);
    expect(metadata.get(manifestResult.entries[0]!.objectKey)).toEqual({ contentType: "application/octet-stream" });
  });

  it("collects only aged consumed staging objects and retains canonical content", async () => {
    const { instance, objects } = setup();
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
      const { session } = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime", allocationGeneration: 1 })).json() as { session: { id: string } };
      await call(instance, "/v1/stage", { sessionId: session.id, stageId: "gc-stage", allocationGeneration: 1, fence: 0, changes: [{ path: "gc.txt", expectedHash: null, contentBase64: btoa("kept canonical") }] });
      await call(instance, "/v1/checkpoint", { sessionId: session.id, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "gc-checkpoint", stageId: "gc-stage" });
      await call(instance, "/v1/stage", { sessionId: session.id, stageId: "gc-empty-stage", allocationGeneration: 1, fence: 0, changes: [] });
      await call(instance, "/v1/checkpoint", { sessionId: session.id, allocationGeneration: 1, fence: 0, baseRevision: 2, idempotencyKey: "gc-empty-checkpoint", stageId: "gc-empty-stage" });
      vi.spyOn(Date, "now").mockReturnValue(now + 8 * 24 * 60 * 60 * 1000);
      const collected = await call(instance, "/v1/gc/staging", {});
      expect(await collected.json()).toMatchObject({ deleted: 1, recordsDeleted: 1, hasMore: false });
      expect([...objects.keys()].some(key => key.includes("/staging/"))).toBe(false);
      expect([...objects.keys()].some(key => key.includes("/content/"))).toBe(true);
    } finally { vi.restoreAllMocks(); }
  });

  it("expires publication receipts and inactive subscriber cursors by bounded metadata indexes", async () => {
    const { instance, storage } = setup();
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
      const { session } = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime", allocationGeneration: 1 })).json() as { session: { id: string } };
      await call(instance, "/v1/checkpoint", { sessionId: session.id, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "expires-receipt", changes: [{ path: "expires.txt", expectedHash: null, contentBase64: btoa("x") }] });
      await call(instance, "/v1/subscriptions/ack", { branch: "main", subscriberId: "offline-reader", revision: 2 });
      expect(await storage.get("receipt:main:expires-receipt")).toBeDefined();
      expect(await storage.get("subscription:main:offline-reader")).toBeDefined();
      vi.spyOn(Date, "now").mockReturnValue(now + 31 * 24 * 60 * 60 * 1000);
      const collected = await call(instance, "/v1/gc/metadata", {});
      expect(await collected.json()).toMatchObject({ deleted: 2, hasMore: false });
      expect(await storage.get("receipt:main:expires-receipt")).toBeUndefined();
      expect(await storage.get("subscription:main:offline-reader")).toBeUndefined();
    } finally { vi.restoreAllMocks(); }
  });

  it("bounds revision polling events and asks readers with expired cursors to reset", async () => {
    const { instance, storage } = setup();
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const { session } = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime", allocationGeneration: 1 })).json() as { session: { id: string } };
    let expectedHash: string | null = null;
    for (let index = 1; index <= 500; index++) {
      const bytes = new TextEncoder().encode(`revision-${index}`);
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      const nextHash = [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, "0")).join("");
      const response = await call(instance, "/v1/checkpoint", {
        sessionId: session.id, allocationGeneration: 1, fence: 0, baseRevision: index,
        idempotencyKey: `event-retention-${index}`,
        changes: [{ path: "revision.txt", expectedHash, contentBase64: btoa(`revision-${index}`) }],
      });
      expect(response.status, `revision ${index}`).toBe(200);
      expectedHash = nextHash;
    }
    expect((await storage.list({ prefix: "revision:main:" })).size).toBe(500);
    expect(await (await call(instance, "/v1/changes?branch=main&afterRevision=0")).json()).toMatchObject({ head: { revision: 501 }, resetRequired: true, cursor: 0 });
    // D15.M1.5 / D15-08: a read that needs a pruned revision says so explicitly, never silently empty.
    expect(await (await call(instance, "/v1/changes?branch=main&afterRevision=0")).json()).toMatchObject({ history_truncated: true });
    const pruned = await call(instance, "/v1/history?branch=main&path=revision.txt&afterRevision=0");
    expect(pruned.status).toBe(200);
    expect(await pruned.json()).toMatchObject({ resetRequired: true, history_truncated: true });
  });

  it("retains staging artifacts according to owner policy and pauses cleanup under a legal hold", async () => {
    const { instance, objects } = setup();
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const configured = await call(instance, "/v1/retention/policy", { scope, actorId: "owner-a", stagingRetentionDays: 30,
      legalHold: true, reason: "Preserve project staging artifacts for an active review." });
    expect(configured.status).toBe(200);
    expect(await configured.json()).toMatchObject({ policy: { stagingRetentionDays: 30, legalHold: { actorId: "owner-a" } } });
    const retainedKey="workspace-v1/tenant/space/project/global/staging/ws_12345678-1234-1234-1234-123456789012/stage-a/file";
    objects.set(retainedKey, new TextEncoder().encode("retained"));
    const held = await call(instance, "/v1/gc/staging", { before: Date.now() - 365 * 24 * 60 * 60 * 1000 });
    expect(await held.json()).toMatchObject({ skipped: true, reason: "legal_hold_active" });
    expect(objects.has(retainedKey)).toBe(true);
    await call(instance, "/v1/retention/policy", { scope, actorId: "owner-a", stagingRetentionDays: 30,
      legalHold: false, reason: "Review concluded; apply the approved retention period." });
    const tooShort = await call(instance, "/v1/gc/staging", { before: Date.now() - 8 * 24 * 60 * 60 * 1000 });
    expect(await tooShort.json()).toMatchObject({ error_code: "staging_retention_too_short" });
    expect(objects.has(retainedKey)).toBe(true);
  });

  it("pauses canonical content collection under a legal hold and fences policy changes during collection", async () => {
    const { instance, objects, storage } = setup();
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    await storage.put("content_gc_backfill_complete", true);
    const heldContentKey = `workspace-v1/tenant/space/project/global/content/${"a".repeat(64)}`;
    objects.set(heldContentKey, new TextEncoder().encode("held canonical bytes"));
    const policyBody = { scope, actorId: "owner-a", stagingRetentionDays: 30, legalHold: true, reason: "Preserve canonical project history for review." };
    await call(instance, "/v1/retention/policy", policyBody);

    const held = await call(instance, "/v1/gc/content", {});
    expect(await held.json()).toMatchObject({ skipped: true, reason: "legal_hold_active" });
    expect(objects.has(heldContentKey)).toBe(true);

    await call(instance, "/v1/retention/policy", { ...policyBody, legalHold: false, reason: "Review concluded; resume approved cleanup." });
    expect((await call(instance, "/v1/gc/content", {})).status).toBe(200);
    const changedDuringCollection = await call(instance, "/v1/retention/policy", policyBody);
    expect(changedDuringCollection.status).toBe(423);
    expect(await changedDuringCollection.json()).toMatchObject({ error_code: "workspace_gc_in_progress" });
    for (let attempts = 0; attempts < 15 && storage.values.has("content_gc"); attempts++) await instance.alarm();
    expect(storage.values.has("content_gc")).toBe(false);
  });

  it("marks all retained manifests before sweeping orphan content and blocks writes during collection", async () => {
    const { instance, objects, storage } = setup();
    const liveBytes = new TextEncoder().encode("live");
    const liveHash = "247610f4dedd4ab7247d07dbda19c81ca9817f85820742cad49d407ffae9e4ed";
    const liveKey = `workspace-v1/tenant/space/project/global/content/${liveHash}`;
    objects.set(liveKey, liveBytes);
    const orphanBytes = new TextEncoder().encode("orphan");
    const orphanHash = "88f6811ab5d8fc6d3177f9b7609ae0fcebfda187e5046b62d38bb539e88b74d7";
    const orphanKey = `workspace-v1/tenant/space/project/global/content/${orphanHash}`;
    objects.set(orphanKey, orphanBytes);
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [{ path: "live.txt", sha256: liveHash, size: liveBytes.length, executable: false, objectKey: liveKey }] });
    const opened = await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime", allocationGeneration: 1 });
    const { session } = await opened.json() as { session: { id: string } };
    await call(instance, "/v1/checkpoint", { sessionId: session.id, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "gc-history-checkpoint", changes: [{ path: "live.txt", expectedHash: liveHash, contentBase64: btoa("current") }] });
    const currentKey = "workspace-v1/tenant/space/project/global/content/97b0560280ed60a5a1eaa1bc45492543c8a986ad5a25b468c427eb83c3e88191";

    const started = await call(instance, "/v1/gc/content", {});
    expect(started.status).toBe(200);
    expect(await started.json()).toMatchObject({ phase: "backfill", hasMore: true });
    expect(storage.alarmAt).not.toBeNull();
    const blocked = await call(instance, "/v1/checkpoint", { sessionId: session.id, allocationGeneration: 1, fence: 0, baseRevision: 2, idempotencyKey: "blocked-during-gc", changes: [{ path: "write.txt", expectedHash: null, contentBase64: btoa("x") }] });
    expect(blocked.status).toBe(423);
    expect(await blocked.json()).toMatchObject({ error_code: "workspace_gc_in_progress" });
    for (let attempts = 0; attempts < 15 && storage.values.has("content_gc"); attempts++) await instance.alarm();
    expect(storage.values.has("content_gc")).toBe(false);
    expect(objects.has(liveKey)).toBe(true);
    expect(objects.has(currentKey)).toBe(true);
    expect(objects.has(orphanKey)).toBe(false);
    expect([...objects.keys()].some(key => key.includes("/gc/marks/"))).toBe(false);
  });

  it("deletes manifests and content not reachable from revision roots after the legacy backfill", async () => {
    const { instance, objects, storage } = setup();
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    await storage.put("content_gc_backfill_complete", true);
    const orphanBytes = new TextEncoder().encode("unreachable");
    const orphanHash = "5e6017027437e595ec72adee0718d78f092cddaa8d31048c9d5ba2ed647ded5e";
    const orphanContentKey = `workspace-v1/tenant/space/project/global/content/${orphanHash}`;
    const orphanEntry = { path: "unreachable.txt", sha256: orphanHash, size: orphanBytes.length, executable: false, objectKey: orphanContentKey };
    const orphanManifest = JSON.stringify([orphanEntry]);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(orphanManifest));
    const manifestHash = [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, "0")).join("");
    const orphanManifestKey = `workspace-v1/tenant/space/project/global/manifests/${manifestHash}.json`;
    objects.set(orphanContentKey, orphanBytes);
    objects.set(orphanManifestKey, new TextEncoder().encode(orphanManifest));

    const started = await call(instance, "/v1/gc/content", {});
    expect(started.status).toBe(200);
    for (let attempts = 0; attempts < 15 && storage.values.has("content_gc"); attempts++) await instance.alarm();
    expect(storage.values.has("content_gc")).toBe(false);
    expect(objects.has(orphanManifestKey)).toBe(false);
    expect(objects.has(orphanContentKey)).toBe(false);
    expect([...objects.keys()].some(key => key.includes("/manifests/"))).toBe(true);
  });

  it("keeps an uploaded object marked until the head transaction commits after GC", async () => {
    const { instance, objects, storage, r2: bucket } = setup();
    const r2 = bucket as unknown as R2Bucket;
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    await storage.put("content_gc_backfill_complete", true);
    const opened = await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime", allocationGeneration: 1 });
    const { session } = await opened.json() as { session: { id: string } };
    const content = new TextEncoder().encode("content uploaded during GC");
    const digest = await crypto.subtle.digest("SHA-256", content);
    const hash = [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
    const contentKey = `workspace-v1/${scope.tenantId}/${scope.spaceId}/${scope.projectId}/${scope.jurisdiction}/content/${hash}`;
    let signalUploadStored!: () => void;
    let releaseUpload!: () => void;
    const uploadStored = new Promise<void>((resolve) => { signalUploadStored = resolve; });
    const uploadRelease = new Promise<void>((resolve) => { releaseUpload = resolve; });
    const originalPut = r2.put.bind(r2);
    vi.spyOn(r2, "put").mockImplementation(async (...args) => {
      const result = await originalPut(...args);
      if (args[0] === contentKey) {
        signalUploadStored();
        await uploadRelease;
      }
      return result;
    });
    const checkpoint = call(instance, "/v1/checkpoint", {
      sessionId: session.id, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "gc-upload-race",
      changes: [{ path: "during-gc.txt", expectedHash: null, contentBase64: btoa("content uploaded during GC") }],
    });
    await uploadStored;
    expect(await (await call(instance, "/v1/gc/content", {})).status).toBe(200);
    for (let attempts = 0; attempts < 20 && storage.values.has("content_gc"); attempts++) await instance.alarm();
    expect(storage.values.has("content_gc")).toBe(false);
    expect(objects.has(contentKey)).toBe(true);
    releaseUpload();
    expect((await checkpoint).status).toBe(200);
    const read = await (await call(instance, "/v1/read?branch=main")).json() as { entries: WorkspaceEntry[] };
    expect(read.entries).toMatchObject([{ path: "during-gc.txt", sha256: hash, objectKey: contentKey }]);
    expect((await storage.list({ prefix: "upload-intent:" })).size).toBe(0);
  });

  it("retains a PUT that committed remotely after the client received a timeout", async () => {
    const { instance, objects, storage, r2: bucket } = setup();
    const r2 = bucket as unknown as R2Bucket;
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    await storage.put("content_gc_backfill_complete", true);
    const opened = await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime", allocationGeneration: 1 });
    const { session } = await opened.json() as { session: { id: string } };
    const content = new TextEncoder().encode("remote commit after timeout");
    const digest = await crypto.subtle.digest("SHA-256", content);
    const hash = [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
    const contentKey = `workspace-v1/${scope.tenantId}/${scope.spaceId}/${scope.projectId}/${scope.jurisdiction}/content/${hash}`;
    let responseWasLost = false;
    const originalPut = r2.put.bind(r2);
    vi.spyOn(r2, "put").mockImplementation(async (...args) => {
      const result = await originalPut(...args);
      if (args[0] === contentKey && !responseWasLost) {
        responseWasLost = true;
        throw new Error("simulated timeout after remote commit");
      }
      return result;
    });
    const request = {
      sessionId: session.id, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "lost-put-response",
      changes: [{ path: "late-commit.txt", expectedHash: null, contentBase64: btoa("remote commit after timeout") }],
    };
    await expect(call(instance, "/v1/checkpoint", request)).rejects.toThrow("simulated timeout after remote commit");
    expect(objects.has(contentKey)).toBe(true);
    expect((await storage.list({ prefix: "upload-intent:" })).size).toBe(1);

    expect((await call(instance, "/v1/gc/content", {})).status).toBe(200);
    for (let attempts = 0; attempts < 20 && storage.values.has("content_gc"); attempts++) await instance.alarm();
    expect(storage.values.has("content_gc")).toBe(false);
    expect(objects.has(contentKey)).toBe(true);

    expect((await call(instance, "/v1/checkpoint", request)).status).toBe(200);
    const read = await (await call(instance, "/v1/read?branch=main")).json() as { entries: WorkspaceEntry[] };
    expect(read.entries).toMatchObject([{ path: "late-commit.txt", sha256: hash, objectKey: contentKey }]);
  });

  it("erases one workspace scope and leaves a tombstone that rejects later reads and writes", async () => {
    const { instance, objects, storage } = setup();
    const content = new TextEncoder().encode("private");
    const hash = "715dc8493c36579a5b116995100f635e3572fdf8703e708ef1a08d943b36774e";
    const key = `workspace-v1/tenant/space/project/global/content/${hash}`;
    objects.set(key, content);
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [{ path: "private.txt", sha256: hash, size: content.length, executable: false, objectKey: key }] });
    const opened = await call(instance, "/v1/open", { scope, branch: "main", actorId: "reader", runtimeId: "reader-runtime", allocationGeneration: 1 });
    const { session } = await opened.json() as { session: { id: string } };
    expect(storage.values.has(`session:${session.id}`)).toBe(true);
    await call(instance, "/v1/subscriptions/ack", { branch: "main", subscriberId: "reader-subscription", revision: 1 });
    expect(storage.values.has("subscription:main:reader-subscription")).toBe(true);
    expect((await call(instance, "/v1/erase/admission", { scope, confirm: true })).status).toBe(200);
    const erased = await call(instance, "/v1/erase", { scope, confirm: true });
    expect(await erased.json()).toMatchObject({ erased: true, scope, objectsDeleted: 2 });
    expect(objects.size).toBe(0);
    expect([...storage.values.keys()]).toEqual(["erased"]); // sessions, subscriptions, aliases, and staging metadata are revoked
    await instance.alarm();
    expect(storage.alarmAt).toBeNull();
    expect((await call(instance, "/v1/head?branch=main")).status).toBe(410);
    expect(await (await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] })).json()).toMatchObject({ error_code: "workspace_erased" });
  });

  it("does not admit project erasure while a legal hold is active and fences hold changes after admission", async () => {
    const { instance, storage } = setup();
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const setRetentionPolicy = (legalHold: boolean) => call(instance, "/v1/retention/policy", {
      scope, actorId: "owner", reason: legalHold ? "Preserve workspace for legal review." : "Legal review hold released by owner.",
      stagingRetentionDays: 30, legalHold,
    });
    expect((await setRetentionPolicy(true)).status).toBe(200);
    const held = await call(instance, "/v1/erase/admission", { scope, confirm: true });
    expect(held.status).toBe(423);
    expect(await held.json()).toMatchObject({ error_code: "legal_hold_active" });
    expect(storage.values.has("erased")).toBe(false);
    expect(storage.values.has("workspace_erasure_admission")).toBe(false);

    expect((await setRetentionPolicy(false)).status).toBe(200);
    expect((await call(instance, "/v1/erase/admission", { scope, confirm: true })).status).toBe(200);
    const reenabled = await setRetentionPolicy(true);
    expect(reenabled.status).toBe(423);
    expect(await reenabled.json()).toMatchObject({ error_code: "workspace_erasure_in_progress" });
    expect((await call(instance, "/v1/erase", { scope, confirm: true })).status).toBe(200);
    expect(storage.values.has("erased")).toBe(true);
  });

  it("exposes bounded operator session inventory and generation-fenced revocation", async () => {
    const { instance } = setup();
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const opened = await call(instance, "/v1/open", { scope, branch: "main", actorId: "private-user", runtimeId: "runtime-a", allocationGeneration: 7 });
    const session = (await opened.json() as { session: { id: string; fence: number } }).session;
    const inventory = await (await call(instance, "/v1/sessions?limit=1")).json() as { sessions: Array<Record<string, unknown>>; hasMore: boolean };
    expect(inventory).toMatchObject({ hasMore: false, sessions: [{ id: session.id, status: "active", branch: "main", allocationGeneration: 7 }] });
    expect(inventory.sessions[0]).not.toHaveProperty("actorId");
    const revoked = await call(instance, "/v1/revoke", { sessionId: session.id, allocationGeneration: 7, fence: session.fence });
    expect(await revoked.json()).toMatchObject({ status: "revoked" });
    const after = await (await call(instance, "/v1/sessions?limit=1")).json() as { sessions: Array<Record<string, unknown>> };
    expect(after.sessions[0]).toMatchObject({ id: session.id, status: "revoked" });
  });

  it("removes a content PUT that finishes after the erasure sweep", async () => {
    const { instance, objects, r2: bucket } = setup();
    const r2 = bucket as unknown as R2Bucket;
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const opened = await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime", allocationGeneration: 1 });
    const { session } = await opened.json() as { session: { id: string } };
    let signalUploadEntered!: () => void;
    let releaseUpload!: () => void;
    const uploadEntered = new Promise<void>((resolve) => { signalUploadEntered = resolve; });
    const uploadRelease = new Promise<void>((resolve) => { releaseUpload = resolve; });
    const originalPut = r2.put.bind(r2);
    vi.spyOn(r2, "put").mockImplementation(async (...args) => {
      if (args[0].includes("/content/")) {
        signalUploadEntered();
        await uploadRelease;
      }
      return originalPut(...args);
    });
    const checkpoint = call(instance, "/v1/checkpoint", {
      sessionId: session.id, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "erase-upload-race",
      changes: [{ path: "late.txt", expectedHash: null, contentBase64: btoa("late upload") }],
    });
    await uploadEntered;
    expect((await call(instance, "/v1/erase/admission", { scope, confirm: true })).status).toBe(200);
    expect((await call(instance, "/v1/erase", { scope, confirm: true })).status).toBe(200);
    releaseUpload();
    expect((await checkpoint).status).toBe(410);
    expect([...objects.keys()].some((key) => key.startsWith(`workspace-v1/${scope.tenantId}/${scope.spaceId}/${scope.projectId}/`))).toBe(false);
  });

  it("rejects stale allocation generations, unsafe paths, and a second live writer", async () => {
    const { instance } = setup({ liveEnabled: true });
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const open = () => call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime", allocationGeneration: 7, mode: "live_single_writer", capabilityEvidence: {
      ...liveEvidence(7),
    } });
    const { session } = await (await open()).json() as { session: { id: string; fence: number } };
    expect((await open()).status).toBe(409);
    const stale = await call(instance, "/v1/checkpoint", { sessionId: session.id, allocationGeneration: 6, fence: session.fence, baseRevision: 1, idempotencyKey: "stale", changes: [] });
    expect(await stale.json()).toMatchObject({ error_code: "allocation_generation_mismatch" });
    const unsafe = await call(instance, "/v1/checkpoint", { sessionId: session.id, allocationGeneration: 7, fence: session.fence, baseRevision: 1, idempotencyKey: "unsafe", changes: [{ path: "../secret", expectedHash: null, contentBase64: btoa("x") }] });
    expect(await unsafe.json()).toMatchObject({ error_code: "invalid_checkpoint" });
  });

  it("returns a capability error instead of admitting live mode without verified runtime evidence", async () => {
    const { instance } = setup();
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const response = await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime", allocationGeneration: 1, mode: "live_single_writer" });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error_code: "capability_unavailable" });
  });

  it("rejects live mode without the exact runtime, authorization, residency, transport, and accounting evidence and never downgrades", async () => {
    const { instance } = setup({ liveEnabled: true, authorityMissing: ["fuseReady", "billingReserved", "authorizationEpoch"] });
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const response = await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime", allocationGeneration: 2,
      mode: "live_single_writer", capabilityEvidence: liveEvidence(2) });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error_code: "capability_unavailable", mode: "live_single_writer", missing: expect.arrayContaining(["fuseReady", "billingReserved", "authorizationEpoch"]) });
    expect(await (await call(instance, "/v1/head?branch=main")).json()).toMatchObject({ head: { revision: 1 } });
  });

  it("requires authority-backed runtime capability verification even when the caller supplies a complete claim", async () => {
    const { instance } = setup({ liveEnabled: true, liveVerifier: false });
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const response = await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime", allocationGeneration: 2,
      mode: "live_single_writer", capabilityEvidence: liveEvidence(2) });
    expect(await response.json()).toMatchObject({ error_code: "capability_unavailable", missing: ["authorityBackedVerification"] });
  });

  it("admits exactly one writer when two live runtimes race", async () => {
    const { instance } = setup({ liveEnabled: true });
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const open = (runtimeId: string, generation: number) => call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId,
      allocationGeneration: generation, mode: "live_single_writer", capabilityEvidence: liveEvidence(generation, { runtimeId }) });
    const results = await Promise.all([open("runtime-race-a", 1), open("runtime-race-b", 2)]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
  });

  it("preserves single-writer admission across repeated competing-runtime races", async () => {
    const { instance } = setup({ liveEnabled: true });
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    let priorFence = 0;
    for (let index = 0; index < 50; index++) {
      const candidates = [`race-${index}-a`, `race-${index}-b`];
      const results = await Promise.all(candidates.map((runtimeId, offset) => {
        const allocationGeneration = index * 2 + offset + 1;
        return call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId, allocationGeneration,
          mode: "live_single_writer", capabilityEvidence: liveEvidence(allocationGeneration, { runtimeId }) });
      }));
      expect(results.filter((result) => result.status === 200)).toHaveLength(1);
      expect(results.filter((result) => result.status === 409)).toHaveLength(1);
      const winningResponse = results.find((result) => result.status === 200);
      if (!winningResponse) throw new Error("competing writer race had no winner");
      const winner = await winningResponse.json() as { session: { id: string; allocationGeneration: number; fence: number } };
      expect(winner.session.fence).toBeGreaterThan(priorFence);
      priorFence = winner.session.fence;
      const revoked = await call(instance, "/v1/revoke", { sessionId: winner.session.id,
        allocationGeneration: winner.session.allocationGeneration, fence: winner.session.fence });
      expect(revoked.status).toBe(200);
    }
  });

  it("uses the authority verifier's selected qualifying runtime instead of silently downgrading the requested runtime", async () => {
    const { instance } = setup({ liveEnabled: true, candidateSelection: { runtimeId: "runtime-qualified", allocationGeneration: 3 } });
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const opened = await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime-preferred", allocationGeneration: 1,
      mode: "live_single_writer", capabilityEvidence: liveEvidence(1, { runtimeId: "runtime-preferred" }) });
    expect(opened.status).toBe(200);
    expect(await opened.json()).toMatchObject({ session: { mode: "live_single_writer", runtimeId: "runtime-qualified", allocationGeneration: 3 } });
  });

  it("creates an isolated branch head without changing the source branch", async () => {
    const { instance, analyticsPoints } = setup({ analytics: true });
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const created = await call(instance, "/v1/branch", { scope, sourceBranch: "main", branch: "runs/agent-a" });
    expect(await created.json()).toMatchObject({ branch: { branch: "runs/agent-a", revision: 1 }, created: true });
    expect(await (await call(instance, "/v1/head?branch=runs%2Fagent-a")).json()).toMatchObject({ branchBase: { parentBranch: "main", revision: 1 } });
    const session = await call(instance, "/v1/open", { scope, branch: "runs/agent-a", actorId: "user", runtimeId: "runtime", allocationGeneration: 1 });
    const opened = await session.json() as { session: { id: string } };
    const published = await call(instance, "/v1/checkpoint", { sessionId: opened.session.id, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "branch-checkpoint", changes: [{ path: "agent.txt", expectedHash: null, contentBase64: btoa("branch only") }] });
    expect(published.status).toBe(200);
    expect(await (await call(instance, "/v1/head?branch=main")).json()).toMatchObject({ head: { revision: 1 } });
    expect(await (await call(instance, "/v1/head?branch=runs%2Fagent-a")).json()).toMatchObject({ head: { revision: 2 } });
    const parent = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime-parent", allocationGeneration: 1 })).json() as { session: { id: string } };
    const parentWrite = await call(instance, "/v1/checkpoint", { sessionId: parent.session.id, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "parent-checkpoint", changes: [{ path: "user.txt", expectedHash: null, contentBase64: btoa("parent only") }] });
    expect(parentWrite.status).toBe(200);
    const merge = await call(instance, "/v1/merge", { sessionId: opened.session.id, targetBranch: "main", allocationGeneration: 1, fence: 0, idempotencyKey: "merge-agent-a" });
    expect(await merge.json()).toMatchObject({ publication: { status: "published", revision: 3, appliedPaths: ["agent.txt"] } });
    const merged = await call(instance, "/v1/read?branch=main");
    expect(await merged.json()).toMatchObject({ head: { revision: 3 }, entries: [{ path: "agent.txt" }, { path: "user.txt" }] });
    const replay = await call(instance, "/v1/merge", { sessionId: opened.session.id, targetBranch: "main", allocationGeneration: 1, fence: 0, idempotencyKey: "merge-agent-a" });
    expect(await replay.json()).toMatchObject({ publication: { status: "published", revision: 3 } });
    expect(analyticsPoints.filter(point => point.blobs[0] === "workspace.ops.merge_attempt")).toHaveLength(2);
    expect(analyticsPoints.filter(point => point.blobs[0] === "workspace.ops.merge_result").map(point => point.blobs[3]).sort()).toEqual(["published", "replayed"]);
    const labels = JSON.stringify(analyticsPoints.map(point => point.blobs));
    expect(labels).not.toContain("agent.txt");
    expect(labels).not.toContain("tenant");
    expect(labels).not.toContain("runtime");
  });

  it("creates a branch only from the caller's exact expected source revision and manifest", async () => {
    const { instance } = setup();
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const current = await (await call(instance, "/v1/head?branch=main")).json() as { head: { revision: number; manifestHash: string } };
    const mismatch = await call(instance, "/v1/branch", { scope, sourceBranch: "main", branch: "workers/stale",
      expectedSourceRevision: current.head.revision + 1, expectedSourceManifestHash: current.head.manifestHash });
    expect(mismatch.status).toBe(409);
    expect(await mismatch.json()).toMatchObject({ error_code: "base_revision_mismatch" });
    const created = await call(instance, "/v1/branch", { scope, sourceBranch: "main", branch: "workers/exact",
      expectedSourceRevision: current.head.revision, expectedSourceManifestHash: current.head.manifestHash });
    expect(created.status).toBe(200);
    expect(await created.json()).toMatchObject({ branch: { branch: "workers/exact", revision: current.head.revision, manifestHash: current.head.manifestHash }, created: true });
    expect((await call(instance, "/v1/branch", { scope, sourceBranch: "main", branch: "workers/invalid-pin",
      expectedSourceRevision: current.head.revision, expectedSourceManifestHash: "wrong" })).status).toBe(400);
  });

  it("keeps a conflicting branch staged without partially merging it", async () => {
    const { instance, objects, analyticsPoints } = setup({ analytics: true });
    const baseBytes = new TextEncoder().encode("base");
    const baseHash = "cae662172fd450bb0cd710a769079c05bfc5d8e35efa6576edc7d0377afdd4a2";
    const childHash = await sha256Hex(new TextEncoder().encode("child"));
    const parentHash = await sha256Hex(new TextEncoder().encode("parent"));
    const baseKey = `workspace-v1/tenant/space/project/global/content/${baseHash}`;
    objects.set(baseKey, baseBytes);
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [{ path: "same.txt", sha256: baseHash, size: baseBytes.length, executable: false, objectKey: baseKey }] });
    await call(instance, "/v1/branch", { scope, sourceBranch: "main", branch: "runs/conflict" });
    const child = await (await call(instance, "/v1/open", { scope, branch: "runs/conflict", actorId: "user", runtimeId: "runtime-child", allocationGeneration: 1 })).json() as { session: { id: string } };
    expect((await call(instance, "/v1/checkpoint", { sessionId: child.session.id, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "child-conflict", changes: [{ path: "same.txt", expectedHash: baseHash, contentBase64: btoa("child") }] })).status).toBe(200);
    const parent = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime-parent", allocationGeneration: 1 })).json() as { session: { id: string } };
    expect((await call(instance, "/v1/checkpoint", { sessionId: parent.session.id, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "parent-conflict", changes: [{ path: "same.txt", expectedHash: baseHash, contentBase64: btoa("parent") }] })).status).toBe(200);
    const merge = await call(instance, "/v1/merge", { sessionId: child.session.id, targetBranch: "main", allocationGeneration: 1, fence: 0, idempotencyKey: "merge-conflict" });
    expect(merge.status).toBe(409);
    expect(await merge.json()).toMatchObject({ publication: { status: "conflicted", appliedPaths: [], conflicts: [
      { path: "same.txt", expectedHash: baseHash, actualHash: parentHash, sourceHash: childHash, reason: "edit_overlap" },
    ] } });
    expect(await (await call(instance, "/v1/head?branch=main")).json()).toMatchObject({ head: { revision: 2 } });
    expect(await (await call(instance, "/v1/head?branch=runs%2Fconflict")).json()).toMatchObject({ head: { revision: 2 } });
    expect(analyticsPoints).toContainEqual(expect.objectContaining({ blobs: ["workspace.ops.merge_conflict", "all", "phase6", "overlap", "", "", "", "", "workspace-ops-v1"], doubles: [1] }));
    expect(analyticsPoints).toContainEqual(expect.objectContaining({ blobs: ["workspace.ops.merge_result", "all", "phase6", "conflicted", "", "", "", "", "workspace-ops-v1"], doubles: [1] }));
  });

  it("keeps a merge conflict response unchanged when Analytics Engine throws", async () => {
    const { merge } = await createMergeConflictCase({ path: "notes.txt", base: "base\n", worker: null, owner: "owner edit\n",
      analytics: true, analyticsFailure: true });
    expect(merge.status).toBe(409);
    expect(await merge.json()).toMatchObject({ publication: { status: "conflicted", appliedPaths: [] } });
  });

  it("records checked no-op merge outcomes with a fixed result category", async () => {
    const { instance, analyticsPoints } = setup({ analytics: true });
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    await call(instance, "/v1/branch", { scope, sourceBranch: "main", branch: "runs/noop" });
    const worker = await (await call(instance, "/v1/open", { scope, branch: "runs/noop", actorId: "worker", runtimeId: "runtime", allocationGeneration: 1 })).json() as { session: { id: string } };
    const response = await call(instance, "/v1/merge", { sessionId: worker.session.id, targetBranch: "main", allocationGeneration: 1, fence: 0, idempotencyKey: "merge-noop" });
    expect(await response.json()).toMatchObject({ publication: { status: "noop", appliedPaths: [] } });
    expect(analyticsPoints).toContainEqual(expect.objectContaining({ blobs: ["workspace.ops.merge_result", "all", "phase6", "noop", "", "", "", "", "workspace-ops-v1"], doubles: [1] }));
  });

  it("merges bounded nonoverlapping text edits through one checked coordinator revision", async () => {
    const { instance, objects } = setup();
    const base = new TextEncoder().encode("one\ntwo\nthree\n");
    const baseHash = await sha256Hex(base);
    const baseKey = `workspace-v1/${scope.tenantId}/${scope.spaceId}/${scope.projectId}/${scope.jurisdiction}/content/${baseHash}`;
    objects.set(baseKey, base);
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [
      { path: "notes.txt", sha256: baseHash, size: base.byteLength, executable: false, objectKey: baseKey },
    ] });
    await call(instance, "/v1/branch", { scope, sourceBranch: "main", branch: "runs/text-merge" });
    const child = await (await call(instance, "/v1/open", { scope, branch: "runs/text-merge", actorId: "worker", runtimeId: "runtime-worker", allocationGeneration: 1 })).json() as { session: { id: string } };
    expect((await call(instance, "/v1/checkpoint", { sessionId: child.session.id, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "worker-edit", changes: [
      { path: "notes.txt", expectedHash: baseHash, contentBase64: btoa("one\ntwo\nTHREE\n") },
    ] })).status).toBe(200);
    const owner = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "owner", runtimeId: "runtime-owner", allocationGeneration: 1 })).json() as { session: { id: string } };
    expect((await call(instance, "/v1/checkpoint", { sessionId: owner.session.id, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "owner-edit", changes: [
      { path: "notes.txt", expectedHash: baseHash, contentBase64: btoa("ONE\ntwo\nthree\n") },
    ] })).status).toBe(200);
    const merged = await call(instance, "/v1/merge", { sessionId: child.session.id, targetBranch: "main", allocationGeneration: 1, fence: 0, idempotencyKey: "merge-text" });
    expect(merged.status).toBe(200);
    expect(await merged.json()).toMatchObject({ publication: { status: "published", revision: 3, conflicts: [], mergeResolutions: [
      { path: "notes.txt", baseHash, targetHash: await sha256Hex(new TextEncoder().encode("ONE\ntwo\nthree\n")),
        sourceHash: await sha256Hex(new TextEncoder().encode("one\ntwo\nTHREE\n")), algorithm: "bounded-lcs-lines-v1" },
    ] } });
    const read = await call(instance, "/v1/read?branch=main");
    const body = await read.json() as { entries: Array<{ path: string; sha256: string; objectKey: string }> };
    const mergedEntry = body.entries.find(entry => entry.path === "notes.txt");
    expect(mergedEntry?.sha256).toBe(await sha256Hex(new TextEncoder().encode("ONE\ntwo\nTHREE\n")));
    expect(new TextDecoder().decode(objects.get(mergedEntry!.objectKey))).toBe("ONE\ntwo\nTHREE\n");
    const replay = await call(instance, "/v1/merge", { sessionId: child.session.id, targetBranch: "main", allocationGeneration: 1, fence: 0, idempotencyKey: "merge-text" });
    expect(await replay.json()).toMatchObject({ publication: { status: "published", revision: 3, mergeResolutions: [{ path: "notes.txt" }] } });
  });

  it("stops a merge that would publish a secret or broken JSON as a conflict, and publishes a clean change (D07.P15.a)", async () => {
    const { instance } = setup();
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const secret = `token=AKIA${"ABCDEFGHIJKLMNOP"}`;
    for (const [name, files, expected] of [
      ["secret", { "config.txt": secret }, "sanity_secret"],
      ["json", { "data.json": "{oops" }, "sanity_invalid_json"],
    ] as const) {
      await call(instance, "/v1/branch", { scope, sourceBranch: "main", branch: `runs/sanity-${name}` });
      const child = await (await call(instance, "/v1/open", { scope, branch: `runs/sanity-${name}`, actorId: "worker", runtimeId: "runtime-worker", allocationGeneration: 1 })).json() as { session: { id: string } };
      expect((await call(instance, "/v1/checkpoint", { sessionId: child.session.id, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: `cp-${name}`,
        changes: Object.entries(files).map(([path, content]) => ({ path, expectedHash: null, contentBase64: btoa(content) })) })).status).toBe(200);
      const merged = await (await call(instance, "/v1/merge", { sessionId: child.session.id, targetBranch: "main", allocationGeneration: 1, fence: 0, idempotencyKey: `merge-${name}` })).json() as { publication: { status: string; conflicts: Array<{ path: string; reason: string }> } };
      expect(merged.publication.status).toBe("conflicted");
      expect(merged.publication.conflicts.map((conflict) => conflict.reason)).toEqual([expected]);
      expect(JSON.stringify(merged)).not.toContain("AKIA");
    }
    expect(await (await call(instance, "/v1/head?branch=main")).json()).toMatchObject({ head: { revision: 1 } });
    await call(instance, "/v1/branch", { scope, sourceBranch: "main", branch: "runs/sanity-clean" });
    const clean = await (await call(instance, "/v1/open", { scope, branch: "runs/sanity-clean", actorId: "worker", runtimeId: "runtime-worker", allocationGeneration: 1 })).json() as { session: { id: string } };
    await call(instance, "/v1/checkpoint", { sessionId: clean.session.id, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "cp-clean", changes: [{ path: "data.json", expectedHash: null, contentBase64: btoa('{"ok":true}') }] });
    expect(await (await call(instance, "/v1/merge", { sessionId: clean.session.id, targetBranch: "main", allocationGeneration: 1, fence: 0, idempotencyKey: "merge-clean" })).json()).toMatchObject({ publication: { status: "published" } });
  });

  it("rejects case-colliding paths and retains both branches", async () => {
    const { instance } = setup();
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    await call(instance, "/v1/branch", { scope, sourceBranch: "main", branch: "runs/case-collision" });
    const child = await (await call(instance, "/v1/open", { scope, branch: "runs/case-collision", actorId: "worker", runtimeId: "runtime-worker", allocationGeneration: 1 })).json() as { session: { id: string } };
    expect((await call(instance, "/v1/checkpoint", { sessionId: child.session.id, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "worker-case-path", changes: [
      { path: "Readme.md", expectedHash: null, contentBase64: btoa("worker") },
    ] })).status).toBe(200);
    const owner = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "owner", runtimeId: "runtime-owner", allocationGeneration: 1 })).json() as { session: { id: string } };
    expect((await call(instance, "/v1/checkpoint", { sessionId: owner.session.id, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "owner-case-path", changes: [
      { path: "README.md", expectedHash: null, contentBase64: btoa("owner") },
    ] })).status).toBe(200);
    const merge = await call(instance, "/v1/merge", { sessionId: child.session.id, targetBranch: "main", allocationGeneration: 1, fence: 0, idempotencyKey: "case-collision" });
    expect(merge.status).toBe(409);
    expect(await merge.json()).toMatchObject({ publication: { status: "conflicted", appliedPaths: [], conflicts: [
      { path: "Readme.md", otherPath: "README.md", reason: "case_collision" },
    ] } });
    expect(await (await call(instance, "/v1/read?branch=main")).json()).toMatchObject({ entries: [{ path: "README.md" }] });
    expect(await (await call(instance, "/v1/read?branch=runs%2Fcase-collision")).json()).toMatchObject({ entries: [{ path: "Readme.md" }] });
  });

  it("publishes a paired path-collision resolution as one checked change set", async () => {
    const { instance, objects } = setup();
    expect((await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] })).status).toBe(200);
    expect((await call(instance, "/v1/branch", { scope, sourceBranch: "main", branch: "runs/pair-collision" })).status).toBe(200);
    const worker = await (await call(instance, "/v1/open", { scope, branch: "runs/pair-collision", actorId: "worker", runtimeId: "runtime-worker", allocationGeneration: 1 })).json() as { session: { id: string } };
    const owner = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "owner", runtimeId: "runtime-owner", allocationGeneration: 1 })).json() as { session: { id: string } };
    const workerContent = "worker filename\n";
    const ownerContent = "owner filename\n";
    const workerHash = await sha256Hex(new TextEncoder().encode(workerContent));
    const ownerHash = await sha256Hex(new TextEncoder().encode(ownerContent));
    expect((await call(instance, "/v1/checkpoint", { sessionId: worker.session.id, allocationGeneration: 1, fence: 0, baseRevision: 1,
      idempotencyKey: "pair-worker-add", changes: [{ path: "Readme.md", expectedHash: null, contentBase64: btoa(workerContent) }] })).status).toBe(200);
    expect((await call(instance, "/v1/checkpoint", { sessionId: owner.session.id, allocationGeneration: 1, fence: 0, baseRevision: 1,
      idempotencyKey: "pair-owner-add", changes: [{ path: "README.md", expectedHash: null, contentBase64: btoa(ownerContent) }] })).status).toBe(200);
    const conflict = await call(instance, "/v1/merge", { sessionId: worker.session.id, targetBranch: "main", allocationGeneration: 1, fence: 0, idempotencyKey: "pair-collision" });
    expect(await conflict.json()).toMatchObject({ publication: { status: "conflicted", conflicts: [{ path: "Readme.md", otherPath: "README.md" }] } });
    const paths = ["README.md", "Readme.md"];
    const result = await publishWorkspaceManualResolution({ scope, actorId: "reviewer", workerId: "worker-pair", attempt: 1,
      targetBranch: "main", sourceBranch: "runs/pair-collision", path: "Readme.md", expectedTargetHash: null, expectedSourceHash: workerHash,
      content: "reviewed filename\n", idempotencyKey: "manual-pair-collision-1", validationCommand: "pnpm test",
      changes: [
        { path: "Readme.md", expectedTargetHash: null, expectedSourceHash: workerHash, content: "reviewed filename\n" },
        { path: "README.md", expectedTargetHash: ownerHash, expectedSourceHash: null, content: null },
      ],
      validate: async request => {
        expect(request.paths).toEqual(paths);
        const fork = await call(instance, "/v1/branch", { scope, sourceBranch: request.reviewBranch, branch: request.validationBranch });
        expect(fork.status).toBe(200);
        return { path: request.path, paths: request.paths, status: "passed", branch: request.validationBranch,
          revision: request.revision, manifestHash: request.manifestHash, targetRevision: request.targetRevision,
          targetManifestHash: request.targetManifestHash, commandHash: request.commandHash, executionId: request.executionId,
          runId: request.runId, durationMs: 10, completedAt: new Date().toISOString(), exitCode: 0 };
      } }, (path, body) => call(instance, path, body));

    expect(result.paths).toEqual(paths);
    expect(result.merge).toMatchObject({ status: "published", appliedPaths: paths });
    expect(await (await call(instance, "/v1/read?branch=main&path=README.md")).json()).toMatchObject({ entries: [] });
    const finalEntry = (await (await call(instance, "/v1/read?branch=main&path=Readme.md")).json() as { entries: Array<{ objectKey: string; sha256: string }> }).entries[0]!;
    expect(new TextDecoder().decode(objects.get(finalEntry.objectKey))).toBe("reviewed filename\n");
    const workerEntry = (await (await call(instance, "/v1/read?branch=runs%2Fpair-collision&path=Readme.md")).json() as { entries: Array<{ objectKey: string }> }).entries[0]!;
    expect(new TextDecoder().decode(objects.get(workerEntry.objectKey))).toBe(workerContent);
  });

  it("reports an exact-content rename/edit candidate and publishes the reviewed two-path resolution atomically", async () => {
    const { instance, objects } = setup();
    const oldPath = "src/original.ts", renamedPath = "src/moved.ts";
    const baseContent = "export const quantity = 1;\n";
    const editedContent = "export const quantity = 2;\n";
    const baseBytes = new TextEncoder().encode(baseContent), editedBytes = new TextEncoder().encode(editedContent);
    const baseHash = await sha256Hex(baseBytes), editedHash = await sha256Hex(editedBytes);
    const baseKey = `workspace-v1/${scope.tenantId}/${scope.spaceId}/${scope.projectId}/${scope.jurisdiction}/content/${baseHash}`;
    objects.set(baseKey, baseBytes);
    expect((await call(instance, "/v1/initialize", { scope, branch: "main", entries: [
      { path: oldPath, sha256: baseHash, size: baseBytes.byteLength, executable: false, objectKey: baseKey },
    ] })).status).toBe(200);
    expect((await call(instance, "/v1/branch", { scope, sourceBranch: "main", branch: "runs/rename-edit" })).status).toBe(200);
    const worker = await (await call(instance, "/v1/open", { scope, branch: "runs/rename-edit", actorId: "worker", runtimeId: "runtime-worker", allocationGeneration: 1 })).json() as { session: { id: string } };
    const owner = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "owner", runtimeId: "runtime-owner", allocationGeneration: 1 })).json() as { session: { id: string } };
    expect((await call(instance, "/v1/checkpoint", { sessionId: owner.session.id, allocationGeneration: 1, fence: 0, baseRevision: 1,
      idempotencyKey: "owner-rename-file", changes: [
        { path: oldPath, expectedHash: baseHash, contentBase64: null },
        { path: renamedPath, expectedHash: null, contentBase64: btoa(baseContent) },
      ] })).status).toBe(200);
    expect((await call(instance, "/v1/checkpoint", { sessionId: worker.session.id, allocationGeneration: 1, fence: 0, baseRevision: 1,
      idempotencyKey: "worker-edit-original", changes: [{ path: oldPath, expectedHash: baseHash, contentBase64: btoa(editedContent) }] })).status).toBe(200);

    const conflictResponse = await call(instance, "/v1/merge", { sessionId: worker.session.id, targetBranch: "main", allocationGeneration: 1, fence: 0,
      idempotencyKey: "rename-edit-conflict" });
    expect(conflictResponse.status).toBe(409);
    expect(await conflictResponse.json()).toMatchObject({ publication: { status: "conflicted", appliedPaths: [], conflicts: [
      { path: oldPath, otherPath: renamedPath, reason: "rename_edit_candidate", actualHash: null, sourceHash: editedHash },
    ] } });

    const resolution = await publishWorkspaceManualResolution({ scope, actorId: "reviewer", workerId: "worker-rename-edit", attempt: 1,
      targetBranch: "main", sourceBranch: "runs/rename-edit", path: oldPath, expectedTargetHash: null, expectedSourceHash: editedHash,
      content: null, idempotencyKey: "resolve-rename-edit-1", validationCommand: "pnpm test", changes: [
        { path: oldPath, expectedTargetHash: null, expectedSourceHash: editedHash, content: null },
        { path: renamedPath, expectedTargetHash: baseHash, expectedSourceHash: null, content: editedContent },
      ], validate: async request => {
        expect(request.paths).toEqual([renamedPath, oldPath]);
        const validationBranch = await call(instance, "/v1/branch", { scope, sourceBranch: request.reviewBranch, branch: request.validationBranch });
        expect(validationBranch.status).toBe(200);
        return { path: request.path, paths: request.paths, status: "passed", branch: request.validationBranch,
          revision: request.revision, manifestHash: request.manifestHash, targetRevision: request.targetRevision,
          targetManifestHash: request.targetManifestHash, commandHash: request.commandHash, executionId: request.executionId,
          runId: request.runId, durationMs: 10, completedAt: new Date().toISOString(), exitCode: 0 };
      } }, (path, body) => call(instance, path, body));
    expect(resolution.validation?.status).toBe("passed");
    expect(resolution.merge.status).toBe("published");
    expect(await (await call(instance, `/v1/read?branch=main&path=${encodeURIComponent(oldPath)}`)).json()).toMatchObject({ entries: [] });
    const finalEntry = (await (await call(instance, `/v1/read?branch=main&path=${encodeURIComponent(renamedPath)}`)).json() as { entries: Array<{ objectKey: string; sha256: string }> }).entries[0]!;
    expect(finalEntry.sha256).toBe(editedHash);
    expect(new TextDecoder().decode(objects.get(finalEntry.objectKey))).toBe(editedContent);
    const retainedWorker = (await (await call(instance, `/v1/read?branch=runs%2Frename-edit&path=${encodeURIComponent(oldPath)}`)).json() as { entries: Array<{ sha256: string }> }).entries[0]!;
    expect(retainedWorker.sha256).toBe(editedHash);
  });

  it("recognizes the rename/edit candidate when the worker branch contains the rename", async () => {
    const { instance, objects } = setup();
    const oldPath = "src/original.ts", renamedPath = "src/moved.ts";
    const baseContent = "export const quantity = 1;\n", editedContent = "export const quantity = 3;\n";
    const baseBytes = new TextEncoder().encode(baseContent), editedBytes = new TextEncoder().encode(editedContent);
    const baseHash = await sha256Hex(baseBytes), editedHash = await sha256Hex(editedBytes);
    const baseKey = `workspace-v1/${scope.tenantId}/${scope.spaceId}/${scope.projectId}/${scope.jurisdiction}/content/${baseHash}`;
    objects.set(baseKey, baseBytes);
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [
      { path: oldPath, sha256: baseHash, size: baseBytes.byteLength, executable: false, objectKey: baseKey },
    ] });
    await call(instance, "/v1/branch", { scope, sourceBranch: "main", branch: "runs/worker-rename-edit" });
    const worker = await (await call(instance, "/v1/open", { scope, branch: "runs/worker-rename-edit", actorId: "worker", runtimeId: "runtime-worker", allocationGeneration: 1 })).json() as { session: { id: string } };
    const owner = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "owner", runtimeId: "runtime-owner", allocationGeneration: 1 })).json() as { session: { id: string } };
    await call(instance, "/v1/checkpoint", { sessionId: worker.session.id, allocationGeneration: 1, fence: 0, baseRevision: 1,
      idempotencyKey: "worker-rename-file", changes: [
        { path: oldPath, expectedHash: baseHash, contentBase64: null },
        { path: renamedPath, expectedHash: null, contentBase64: btoa(baseContent) },
      ] });
    await call(instance, "/v1/checkpoint", { sessionId: owner.session.id, allocationGeneration: 1, fence: 0, baseRevision: 1,
      idempotencyKey: "owner-edit-original", changes: [{ path: oldPath, expectedHash: baseHash, contentBase64: btoa(editedContent) }] });
    const merge = await call(instance, "/v1/merge", { sessionId: worker.session.id, targetBranch: "main", allocationGeneration: 1, fence: 0,
      idempotencyKey: "worker-rename-edit-conflict" });
    expect(await merge.json()).toMatchObject({ publication: { status: "conflicted", appliedPaths: [], conflicts: [
      { path: oldPath, otherPath: renamedPath, reason: "rename_edit_candidate", actualHash: editedHash, sourceHash: null },
    ] } });
  });

  it("does not guess a rename pair when multiple exact-content added paths are ambiguous", async () => {
    const { instance, objects } = setup();
    const oldPath = "src/original.ts", content = "export const quantity = 1;\n", edited = "export const quantity = 4;\n";
    const bytes = new TextEncoder().encode(content), editedBytes = new TextEncoder().encode(edited);
    const hash = await sha256Hex(bytes), editedHash = await sha256Hex(editedBytes);
    const key = `workspace-v1/${scope.tenantId}/${scope.spaceId}/${scope.projectId}/${scope.jurisdiction}/content/${hash}`;
    objects.set(key, bytes);
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [
      { path: oldPath, sha256: hash, size: bytes.byteLength, executable: false, objectKey: key },
    ] });
    await call(instance, "/v1/branch", { scope, sourceBranch: "main", branch: "runs/ambiguous-rename" });
    const worker = await (await call(instance, "/v1/open", { scope, branch: "runs/ambiguous-rename", actorId: "worker", runtimeId: "runtime-worker", allocationGeneration: 1 })).json() as { session: { id: string } };
    const owner = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "owner", runtimeId: "runtime-owner", allocationGeneration: 1 })).json() as { session: { id: string } };
    await call(instance, "/v1/checkpoint", { sessionId: owner.session.id, allocationGeneration: 1, fence: 0, baseRevision: 1,
      idempotencyKey: "owner-ambiguous-copy", changes: [
        { path: oldPath, expectedHash: hash, contentBase64: null },
        { path: "src/first-copy.ts", expectedHash: null, contentBase64: btoa(content) },
        { path: "src/second-copy.ts", expectedHash: null, contentBase64: btoa(content) },
      ] });
    await call(instance, "/v1/checkpoint", { sessionId: worker.session.id, allocationGeneration: 1, fence: 0, baseRevision: 1,
      idempotencyKey: "worker-ambiguous-edit", changes: [{ path: oldPath, expectedHash: hash, contentBase64: btoa(edited) }] });
    const merge = await call(instance, "/v1/merge", { sessionId: worker.session.id, targetBranch: "main", allocationGeneration: 1, fence: 0,
      idempotencyKey: "ambiguous-rename-edit-conflict" });
    const body = await merge.json() as { publication: { status: string; appliedPaths: string[]; conflicts: Array<Record<string, unknown>> } };
    expect(body).toMatchObject({ publication: { status: "conflicted", appliedPaths: [], conflicts: [
      { path: oldPath, reason: "delete_edit_or_path_collision", actualHash: null, sourceHash: editedHash },
    ] } });
    expect(body.publication.conflicts[0]).not.toHaveProperty("otherPath");
  });

  it("does not stage any paired-path resolution when one expected target hash is stale", async () => {
    const { instance, objects } = setup();
    expect((await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] })).status).toBe(200);
    expect((await call(instance, "/v1/branch", { scope, sourceBranch: "main", branch: "runs/pair-stale" })).status).toBe(200);
    const worker = await (await call(instance, "/v1/open", { scope, branch: "runs/pair-stale", actorId: "worker", runtimeId: "runtime-worker", allocationGeneration: 1 })).json() as { session: { id: string } };
    const owner = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "owner", runtimeId: "runtime-owner", allocationGeneration: 1 })).json() as { session: { id: string } };
    const workerContent = "worker filename\n";
    const ownerContent = "owner filename\n";
    const workerHash = await sha256Hex(new TextEncoder().encode(workerContent));
    const ownerHash = await sha256Hex(new TextEncoder().encode(ownerContent));
    expect((await call(instance, "/v1/checkpoint", { sessionId: worker.session.id, allocationGeneration: 1, fence: 0, baseRevision: 1,
      idempotencyKey: "pair-stale-worker-add", changes: [{ path: "Readme.md", expectedHash: null, contentBase64: btoa(workerContent) }] })).status).toBe(200);
    expect((await call(instance, "/v1/checkpoint", { sessionId: owner.session.id, allocationGeneration: 1, fence: 0, baseRevision: 1,
      idempotencyKey: "pair-stale-owner-add", changes: [{ path: "README.md", expectedHash: null, contentBase64: btoa(ownerContent) }] })).status).toBe(200);
    const validate = vi.fn(async () => { throw new Error("stale paired target must not be validated"); });
    const paths = ["README.md", "Readme.md"];
    const input = { scope, actorId: "reviewer", workerId: "worker-pair-stale", attempt: 1, targetBranch: "main", sourceBranch: "runs/pair-stale",
      path: "Readme.md", expectedTargetHash: null, expectedSourceHash: workerHash, content: "reviewed filename\n", idempotencyKey: "manual-pair-stale-1",
      validationCommand: "pnpm test", changes: [
        { path: "Readme.md", expectedTargetHash: null, expectedSourceHash: workerHash, content: "reviewed filename\n" },
        { path: "README.md", expectedTargetHash: "f".repeat(64), expectedSourceHash: null, content: null },
      ], validate };
    await expect(publishWorkspaceManualResolution(input, (path, body) => call(instance, path, body)))
      .rejects.toThrow("workspace_manual_resolution_stale_target:");
    expect(validate).not.toHaveBeenCalled();
    const operationDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([
      scope, input.workerId, input.attempt, input.targetBranch, paths, input.idempotencyKey,
    ])));
    const operationHex = [...new Uint8Array(operationDigest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
    const reviewBranch = `manual/${operationHex.slice(0, 48)}`;
    const reviewEntries = (await (await call(instance, `/v1/read?branch=${encodeURIComponent(reviewBranch)}`)).json() as { entries: Array<{ path: string; objectKey: string }> }).entries;
    expect(reviewEntries.map(entry => entry.path)).toEqual(["README.md"]);
    expect(new TextDecoder().decode(objects.get(reviewEntries[0]!.objectKey))).toBe(ownerContent);
    const targetEntries = (await (await call(instance, "/v1/read?branch=main")).json() as { entries: Array<{ path: string }> }).entries;
    expect(targetEntries.map(entry => entry.path)).toEqual(["README.md"]);
    expect(ownerHash).toBe(reviewEntries.length ? await sha256Hex(objects.get(reviewEntries[0]!.objectKey)!) : null);
  });

  it("keeps delete-versus-edit conflicts structured and unpublished", async () => {
    const { instance, merge, analyticsPoints } = await createMergeConflictCase({ path: "notes.txt", base: "base\n", worker: null, owner: "owner edit\n", analytics: true });
    expect(merge.status).toBe(409);
    expect(await merge.json()).toMatchObject({ publication: { status: "conflicted", appliedPaths: [], conflicts: [
      { path: "notes.txt", reason: "delete_edit_or_path_collision", sourceHash: null },
    ] } });
    expect(await (await call(instance, "/v1/head?branch=main")).json()).toMatchObject({ head: { revision: 2 } });
    expect(await (await call(instance, "/v1/read?branch=main")).json()).toMatchObject({ entries: [{ path: "notes.txt" }] });
    expect(await (await call(instance, "/v1/read?branch=runs%2Freview-conflict")).json()).toMatchObject({ entries: [] });
    expect(analyticsPoints).toContainEqual(expect.objectContaining({ blobs: ["workspace.ops.merge_conflict", "all", "phase6", "delete_edit", "", "", "", "", "workspace-ops-v1"], doubles: [1] }));
  });

  it("publishes reviewer-authored text through a retained checked branch and retries after publication", async () => {
    const { instance, objects, merge } = await createMergeConflictCase({ path: "src/example.ts", base: "base\n", worker: "worker edit\n", owner: "target edit\n" });
    expect(merge.status).toBe(409);
    const targetHash = await sha256Hex(new TextEncoder().encode("target edit\n"));
    const sourceHash = await sha256Hex(new TextEncoder().encode("worker edit\n"));
    const input = { scope, actorId: "reviewer", workerId: "worker-a", attempt: 1, targetBranch: "main", path: "src/example.ts",
      sourceBranch: "runs/review-conflict", expectedTargetHash: targetHash, expectedSourceHash: sourceHash,
      content: "reviewed implementation\n", idempotencyKey: "manual-review-1" };
    const requestCoordinator = (path: string, body?: Record<string, unknown>) => call(instance, path, body);
    const first = await publishWorkspaceManualResolution(input, requestCoordinator);
    const replay = await publishWorkspaceManualResolution(input, requestCoordinator);

    expect(first.merge).toMatchObject({ status: "published", appliedPaths: ["src/example.ts"], sourceBranch: first.reviewBranch,
      sourceRevision: 3, sourceBaseRevision: 2, targetManifestHash: expect.any(String) });
    expect(replay.merge.id).toBe(first.merge.id);
    const targetRead = await call(instance, "/v1/read?branch=main&path=src%2Fexample.ts");
    const targetEntry = (await targetRead.json() as { entries: Array<{ objectKey: string }> }).entries[0];
    expect(new TextDecoder().decode(objects.get(targetEntry.objectKey))).toBe("reviewed implementation\n");
    const workerRead = await call(instance, "/v1/read?branch=runs%2Freview-conflict&path=src%2Fexample.ts");
    const workerEntry = (await workerRead.json() as { entries: Array<{ objectKey: string }> }).entries[0];
    expect(new TextDecoder().decode(objects.get(workerEntry.objectKey))).toBe("worker edit\n");
    expect(await (await call(instance, `/v1/head?branch=${encodeURIComponent(first.reviewBranch)}`)).status).toBe(200);
  });

  it("validates the exact retained review revision before publishing a manual resolution", async () => {
    const { instance, merge } = await createMergeConflictCase({ path: "src/validated.ts", base: "base\n", worker: "worker edit\n", owner: "target edit\n" });
    expect(merge.status).toBe(409);
    const targetHash = await sha256Hex(new TextEncoder().encode("target edit\n"));
    const sourceHash = await sha256Hex(new TextEncoder().encode("worker edit\n"));
    const validationCalls: Array<{ revision: number; manifestHash: string }> = [];
    const result = await publishWorkspaceManualResolution({ scope, actorId: "reviewer", workerId: "worker-validated", attempt: 1,
      targetBranch: "main", sourceBranch: "runs/review-conflict", path: "src/validated.ts", expectedTargetHash: targetHash,
      expectedSourceHash: sourceHash, content: "reviewed and validated\n", idempotencyKey: "manual-validated-1", validationCommand: "pnpm test",
      validate: async request => {
        const legacyBranchDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([
          scope, "worker-validated", 1, "main", "src/validated.ts", "manual-validated-1",
        ])));
        const legacyBranchHash = [...new Uint8Array(legacyBranchDigest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
        expect(request.reviewBranch).toBe(`manual/${legacyBranchHash.slice(0, 48)}`);
        const legacyCommandHash = await sha256Hex(new TextEncoder().encode("pnpm test"));
        const legacyExecutionDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([
          scope, "worker-validated", 1, "main", "src/validated.ts", "manual-validated-1", legacyCommandHash,
        ])));
        const legacyExecutionHash = [...new Uint8Array(legacyExecutionDigest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
        expect(request.executionId).toBe(`manual-validation-${legacyExecutionHash.slice(0, 40)}`);
        expect(await (await call(instance, "/v1/head?branch=main")).json()).toMatchObject({ head: { revision: 2 } });
        const fork = await call(instance, "/v1/branch", { scope, sourceBranch: request.reviewBranch, branch: request.validationBranch });
        expect(fork.status).toBe(200);
        const validationHead = await (await call(instance, `/v1/head?branch=${encodeURIComponent(request.validationBranch)}`)).json() as { head: { revision: number; manifestHash: string } };
        expect(validationHead.head).toMatchObject({ revision: request.revision, manifestHash: request.manifestHash });
        validationCalls.push({ revision: request.revision, manifestHash: request.manifestHash });
        return { path: request.path, paths: request.paths, status: "passed", branch: request.validationBranch, revision: request.revision,
          manifestHash: request.manifestHash, targetRevision: request.targetRevision, targetManifestHash: request.targetManifestHash,
          commandHash: request.commandHash, executionId: request.executionId, runId: request.runId,
          durationMs: 10, completedAt: new Date().toISOString(), exitCode: 0 };
      } }, (path, body) => call(instance, path, body));

    expect(validationCalls).toHaveLength(1);
    expect(result.validation).toMatchObject({ status: "passed", revision: validationCalls[0]!.revision,
      manifestHash: validationCalls[0]!.manifestHash, branch: expect.stringMatching(/^race\/manual-validation\//) });
    expect(result.merge.status).toBe("published");
  });

  it("does not publish when validation fails on the pinned review revision", async () => {
    const { instance, merge } = await createMergeConflictCase({ path: "src/failing-validation.ts", base: "base\n", worker: "worker edit\n", owner: "target edit\n" });
    expect(merge.status).toBe(409);
    const targetHash = await sha256Hex(new TextEncoder().encode("target edit\n"));
    const sourceHash = await sha256Hex(new TextEncoder().encode("worker edit\n"));
    await expect(publishWorkspaceManualResolution({ scope, actorId: "reviewer", workerId: "worker-validation-fails", attempt: 1,
      targetBranch: "main", sourceBranch: "runs/review-conflict", path: "src/failing-validation.ts", expectedTargetHash: targetHash,
      expectedSourceHash: sourceHash, content: "reviewed but broken\n", idempotencyKey: "manual-validation-fails-1", validationCommand: "pnpm test",
      validate: async request => ({ path: request.path, paths: request.paths, status: "failed", branch: request.validationBranch, revision: request.revision,
        manifestHash: request.manifestHash, targetRevision: request.targetRevision, targetManifestHash: request.targetManifestHash,
        commandHash: request.commandHash, executionId: request.executionId, runId: request.runId,
        durationMs: 12, completedAt: new Date().toISOString(), exitCode: 1, reason: "test_command_failed" }) },
    (path, body) => call(instance, path, body))).rejects.toThrow("workspace_manual_validation_failed");
    expect(await (await call(instance, "/v1/head?branch=main")).json()).toMatchObject({ head: { revision: 2 } });
  });

  it("rejects a target head race after validation at the Coordinator merge boundary", async () => {
    const { instance, storage, merge } = await createMergeConflictCase({ path: "src/race-checked.ts", base: "base\n", worker: "worker edit\n", owner: "target edit\n" });
    expect(merge.status).toBe(409);
    const targetHash = await sha256Hex(new TextEncoder().encode("target edit\n"));
    const sourceHash = await sha256Hex(new TextEncoder().encode("worker edit\n"));
    let raced = false;
    const requestCoordinator = async (path: string, body?: Record<string, unknown>) => {
      if (path === "/v1/merge" && !raced) {
        raced = true;
        const current = storage.values.get("head:main") as { revision: number; parentRevision: number | null; updatedAt: string };
        storage.values.set("head:main", { ...current, revision: current.revision + 1, parentRevision: current.revision, updatedAt: new Date().toISOString() });
      }
      return call(instance, path, body);
    };
    await expect(publishWorkspaceManualResolution({ scope, actorId: "reviewer", workerId: "worker-target-race", attempt: 1,
      targetBranch: "main", sourceBranch: "runs/review-conflict", path: "src/race-checked.ts", expectedTargetHash: targetHash,
      expectedSourceHash: sourceHash, content: "validated resolution\n", idempotencyKey: "manual-target-race-1", validationCommand: "pnpm test",
      validate: async request => ({ path: request.path, paths: request.paths, status: "passed", branch: request.validationBranch, revision: request.revision,
        manifestHash: request.manifestHash, targetRevision: request.targetRevision, targetManifestHash: request.targetManifestHash,
        commandHash: request.commandHash, executionId: request.executionId, runId: request.runId,
        durationMs: 10, completedAt: new Date().toISOString(), exitCode: 0 }) }, requestCoordinator)).rejects.toThrow("workspace_manual_resolution_merge_failed:409");
    expect(raced).toBe(true);
    expect(await (await call(instance, "/v1/head?branch=main")).json()).toMatchObject({ head: { revision: 3 } });
    expect(await (await call(instance, "/v1/read?branch=main&path=src%2Frace-checked.ts")).json()).toMatchObject({
      entries: [{ sha256: targetHash }],
    });
  });

  it("publishes a reviewer deletion while retaining the original worker file", async () => {
    const { instance, objects } = setup();
    const bytes = new TextEncoder().encode("target version\n");
    const hash = await sha256Hex(bytes);
    const objectKey = `workspace-v1/${scope.tenantId}/${scope.spaceId}/${scope.projectId}/${scope.jurisdiction}/content/${hash}`;
    objects.set(objectKey, bytes);
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [
      { path: "src/remove.ts", sha256: hash, size: bytes.byteLength, executable: false, objectKey, contentType: "text/typescript" },
    ] });
    await call(instance, "/v1/branch", { scope, sourceBranch: "main", branch: "workers/worker-delete" });
    const result = await publishWorkspaceManualResolution({ scope, actorId: "reviewer", workerId: "worker-delete", attempt: 1,
      targetBranch: "main", sourceBranch: "workers/worker-delete", path: "src/remove.ts", expectedTargetHash: hash,
      expectedSourceHash: hash, content: null, idempotencyKey: "manual-delete-1" },
    (path, body) => call(instance, path, body));

    expect(result.merge).toMatchObject({ status: "published", appliedPaths: ["src/remove.ts"] });
    expect(await (await call(instance, "/v1/read?branch=main&path=src%2Fremove.ts")).json()).toMatchObject({ entries: [] });
    expect(await (await call(instance, "/v1/read?branch=workers%2Fworker-delete&path=src%2Fremove.ts")).json()).toMatchObject({ entries: [{ sha256: hash }] });
  });

  it("copies bounded binary bytes by verified hash and preserves them across retry", async () => {
    const { instance, objects } = setup();
    const baseBytes = new Uint8Array([0x00, 0x10, 0x20]);
    const workerBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x42]);
    const targetBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x01, 0xfe, 0x24]);
    const baseHash = await sha256Hex(baseBytes);
    const workerHash = await sha256Hex(workerBytes);
    const targetHash = await sha256Hex(targetBytes);
    const objectKey = (hash: string) => `workspace-v1/${scope.tenantId}/${scope.spaceId}/${scope.projectId}/${scope.jurisdiction}/content/${hash}`;
    objects.set(objectKey(baseHash), baseBytes);
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [
      { path: "assets/icon.png", sha256: baseHash, size: baseBytes.byteLength, executable: false, objectKey: objectKey(baseHash), contentType: "image/png" },
    ] });
    await call(instance, "/v1/branch", { scope, sourceBranch: "main", branch: "runs/binary-conflict" });
    const worker = await (await call(instance, "/v1/open", { scope, branch: "runs/binary-conflict", actorId: "worker", runtimeId: "binary-worker", allocationGeneration: 1 })).json() as { session: { id: string } };
    const owner = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "owner", runtimeId: "binary-owner", allocationGeneration: 1 })).json() as { session: { id: string } };
    const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
    expect((await call(instance, "/v1/checkpoint", { sessionId: worker.session.id, allocationGeneration: 1, fence: 0, baseRevision: 1,
      idempotencyKey: "binary-worker-update", changes: [{ path: "assets/icon.png", expectedHash: baseHash, contentBase64: toBase64(workerBytes),
        contentType: "image/png", executable: false }] })).status).toBe(200);
    expect((await call(instance, "/v1/checkpoint", { sessionId: owner.session.id, allocationGeneration: 1, fence: 0, baseRevision: 1,
      idempotencyKey: "binary-target-update", changes: [{ path: "assets/icon.png", expectedHash: baseHash, contentBase64: toBase64(targetBytes),
        contentType: "image/png", executable: false }] })).status).toBe(200);
    expect((await call(instance, "/v1/merge", { sessionId: worker.session.id, targetBranch: "main", allocationGeneration: 1, fence: 0,
      idempotencyKey: "binary-conflict" })).status).toBe(409);

    const input = { scope, actorId: "reviewer", workerId: "worker-binary", attempt: 1, targetBranch: "main", sourceBranch: "runs/binary-conflict",
      path: "assets/icon.png", expectedTargetHash: targetHash, expectedSourceHash: workerHash, content: null, copyFrom: "worker" as const,
      copyBucket: { async get(key: string) { const bytes = objects.get(key); return bytes ? { size: bytes.byteLength, async arrayBuffer() { return bytes.slice().buffer; } } : null; } },
      idempotencyKey: "manual-copy-binary-1" };
    const requestCoordinator = (path: string, body?: Record<string, unknown>) => call(instance, path, body);
    const first = await publishWorkspaceManualResolution(input, requestCoordinator);
    const replay = await publishWorkspaceManualResolution(input, requestCoordinator);
    expect(first.merge).toMatchObject({ status: "published", appliedPaths: ["assets/icon.png"] });
    expect(replay.merge.id).toBe(first.merge.id);
    const targetEntry = (await (await call(instance, "/v1/read?branch=main&path=assets%2Ficon.png")).json() as { entries: Array<{ sha256: string; objectKey: string; contentType: string }> }).entries[0]!;
    expect(targetEntry).toMatchObject({ sha256: workerHash, contentType: "image/png" });
    expect([...objects.get(targetEntry.objectKey)!]).toEqual([...workerBytes]);
    const workerEntry = (await (await call(instance, "/v1/read?branch=runs%2Fbinary-conflict&path=assets%2Ficon.png")).json() as { entries: Array<{ sha256: string; objectKey: string }> }).entries[0]!;
    expect(workerEntry.sha256).toBe(workerHash);
    expect([...objects.get(workerEntry.objectKey)!]).toEqual([...workerBytes]);
  });

  it("keeps a binary path-collision choice atomic with its paired deletion", async () => {
    const { instance, objects } = setup();
    const workerBytes = new Uint8Array([0x00, 0xff, 0x41, 0x80]);
    const targetBytes = new Uint8Array([0x00, 0xfe, 0x42, 0x81]);
    const workerHash = await sha256Hex(workerBytes);
    const targetHash = await sha256Hex(targetBytes);
    const objectKey = (hash: string) => `workspace-v1/${scope.tenantId}/${scope.spaceId}/${scope.projectId}/${scope.jurisdiction}/content/${hash}`;
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    await call(instance, "/v1/branch", { scope, sourceBranch: "main", branch: "runs/binary-path-pair" });
    const worker = await (await call(instance, "/v1/open", { scope, branch: "runs/binary-path-pair", actorId: "worker", runtimeId: "binary-pair-worker", allocationGeneration: 1 })).json() as { session: { id: string } };
    const owner = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "owner", runtimeId: "binary-pair-owner", allocationGeneration: 1 })).json() as { session: { id: string } };
    const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
    expect((await call(instance, "/v1/checkpoint", { sessionId: worker.session.id, allocationGeneration: 1, fence: 0, baseRevision: 1,
      idempotencyKey: "binary-pair-worker-add", changes: [{ path: "Readme.bin", expectedHash: null, contentBase64: toBase64(workerBytes), contentType: "application/octet-stream" }] })).status).toBe(200);
    expect((await call(instance, "/v1/checkpoint", { sessionId: owner.session.id, allocationGeneration: 1, fence: 0, baseRevision: 1,
      idempotencyKey: "binary-pair-owner-add", changes: [{ path: "README.bin", expectedHash: null, contentBase64: toBase64(targetBytes), contentType: "application/octet-stream" }] })).status).toBe(200);
    expect((await call(instance, "/v1/merge", { sessionId: worker.session.id, targetBranch: "main", allocationGeneration: 1, fence: 0,
      idempotencyKey: "binary-pair-conflict" })).status).toBe(409);
    const changes = [
      { path: "Readme.bin", expectedTargetHash: null, expectedSourceHash: workerHash, content: null, copyFrom: "worker" as const },
      { path: "README.bin", expectedTargetHash: targetHash, expectedSourceHash: null, content: null },
    ];
    const result = await publishWorkspaceManualResolution({ scope, actorId: "reviewer", workerId: "worker-binary-pair", attempt: 1,
      targetBranch: "main", sourceBranch: "runs/binary-path-pair", path: "Readme.bin", expectedTargetHash: null,
      expectedSourceHash: workerHash, content: null, copyFrom: "worker", changes, idempotencyKey: "manual-binary-pair-1",
      copyBucket: { async get(key: string) { const bytes = objects.get(key); return bytes ? { size: bytes.byteLength, async arrayBuffer() { return bytes.slice().buffer; } } : null; } },
    }, (path, body) => call(instance, path, body));

    expect(result.merge).toMatchObject({ status: "published", appliedPaths: ["README.bin", "Readme.bin"] });
    const targetEntries = (await (await call(instance, "/v1/read?branch=main")).json() as { entries: Array<{ path: string; sha256: string; objectKey: string }> }).entries;
    expect(targetEntries.map(entry => entry.path)).toEqual(["Readme.bin"]);
    expect(targetEntries[0]!.sha256).toBe(workerHash);
    expect([...objects.get(targetEntries[0]!.objectKey)!]).toEqual([...workerBytes]);
    const workerEntries = (await (await call(instance, "/v1/read?branch=runs%2Fbinary-path-pair")).json() as { entries: Array<{ path: string; objectKey: string }> }).entries;
    expect(workerEntries).toHaveLength(1);
    expect([...objects.get(workerEntries[0]!.objectKey)!]).toEqual([...workerBytes]);
  });

  it("rejects a stale manual target without changing the parent", async () => {
    const { instance } = await createMergeConflictCase({ path: "src/stale.ts", base: "base\n", worker: "worker\n", owner: "target\n" });
    const oldTargetHash = await sha256Hex(new TextEncoder().encode("target\n"));
    const sourceHash = await sha256Hex(new TextEncoder().encode("worker\n"));
    const opened = await call(instance, "/v1/open", { scope, branch: "main", actorId: "owner", runtimeId: "runtime-owner", allocationGeneration: 1 });
    const session = await opened.json() as { session: { id: string }; head: { revision: number } };
    await call(instance, "/v1/checkpoint", { sessionId: session.session.id, allocationGeneration: 1, fence: 0, baseRevision: session.head.revision,
      idempotencyKey: "owner-newer-change", changes: [{ path: "src/stale.ts", expectedHash: oldTargetHash, contentBase64: btoa("newer target\n") }] });
    await expect(publishWorkspaceManualResolution({ scope, actorId: "reviewer", workerId: "worker-stale", attempt: 1, targetBranch: "main",
      sourceBranch: "runs/review-conflict", path: "src/stale.ts", expectedTargetHash: oldTargetHash, expectedSourceHash: sourceHash,
      content: "reviewed\n", idempotencyKey: "manual-stale-1" },
    (path, body) => call(instance, path, body))).rejects.toThrow("workspace_manual_resolution_stale_target");
    expect(await (await call(instance, "/v1/head?branch=main")).json()).toMatchObject({ head: { revision: 3 } });
  });

  it("rejects a stale worker source before creating a review branch", async () => {
    const { instance, storage } = await createMergeConflictCase({ path: "src/source.ts", base: "base\n", worker: "worker\n", owner: "target\n" });
    const oldTargetHash = await sha256Hex(new TextEncoder().encode("target\n"));
    const oldSourceHash = await sha256Hex(new TextEncoder().encode("worker\n"));
    const opened = await call(instance, "/v1/open", { scope, branch: "runs/review-conflict", actorId: "worker", runtimeId: "runtime-worker", allocationGeneration: 1 });
    const session = await opened.json() as { session: { id: string }; head: { revision: number } };
    await call(instance, "/v1/checkpoint", { sessionId: session.session.id, allocationGeneration: 1, fence: 0, baseRevision: session.head.revision,
      idempotencyKey: "worker-newer-change", changes: [{ path: "src/source.ts", expectedHash: oldSourceHash, contentBase64: btoa("newer worker\n") }] });
    await expect(publishWorkspaceManualResolution({ scope, actorId: "reviewer", workerId: "worker-source", attempt: 1,
      targetBranch: "main", sourceBranch: "runs/review-conflict", path: "src/source.ts", expectedTargetHash: oldTargetHash,
      expectedSourceHash: oldSourceHash, content: "reviewed\n", idempotencyKey: "manual-source-stale-1" },
    (path, body) => call(instance, path, body))).rejects.toThrow("workspace_manual_resolution_stale_source");
    expect(await (await call(instance, "/v1/head?branch=main")).json()).toMatchObject({ head: { revision: 2 } });
    expect([...storage.values.keys()].some(key => key.startsWith("head:manual/"))).toBe(false);
  });

  it.each([
    { name: "binary content", path: "payload.bin", contentType: "application/octet-stream", base: "base\0", worker: "worker\0", owner: "owner\0", reason: "review_required" },
    { name: "shared manifest", path: "package.json", contentType: "application/json; charset=utf-8", base: "{}", worker: "{\"worker\":true}", owner: "{\"owner\":true}", reason: "review_required" },
    { name: "over-size text", path: "large.txt", base: "base\n", worker: "w".repeat(256 * 1024 + 1), owner: "o".repeat(256 * 1024 + 1), reason: "size_limit" },
  ])("routes $name to explicit review without publication", async ({ path, contentType, base, worker, owner, reason }) => {
    const { instance, merge } = await createMergeConflictCase({ path, base, worker, owner, ...(contentType ? { contentType } : {}) });
    expect(merge.status).toBe(409);
    expect(await merge.json()).toMatchObject({ publication: { status: "conflicted", appliedPaths: [], conflicts: [{ path, reason }] } });
    expect(await (await call(instance, "/v1/head?branch=main")).json()).toMatchObject({ head: { revision: 2 } });
    expect(await (await call(instance, "/v1/read?branch=runs%2Freview-conflict")).json()).toMatchObject({ head: { revision: 2 } });
  });

  it("requires a committed revision for writer handoff and rejects stale writes after fencing", async () => {
    const noControl = setup({ liveEnabled: true });
    await call(noControl.instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const noControlSession = await (await call(noControl.instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime-a", allocationGeneration: 7,
      mode: "live_single_writer", capabilityEvidence: liveEvidence(7, { runtimeId: "runtime-a" }) })).json() as { session: { id: string; fence: number } };
    const forgedReceipt = await call(noControl.instance, "/v1/handoff", { sessionId: noControlSession.session.id, targetRuntimeId: "runtime-b", allocationGeneration: 7,
      targetAllocationGeneration: 8, checkpointRevision: 1, drained: true,
      flushReceipt: { id: "caller-invented", status: "flushed", sessionId: noControlSession.session.id, runtimeId: "runtime-a", allocationGeneration: 7, fence: noControlSession.session.fence, revision: 1 },
      targetCapabilityEvidence: liveEvidence(8, { runtimeId: "runtime-b" }) });
    expect(await forgedReceipt.json()).toMatchObject({ error_code: "runtime_control_unavailable" });

    const { instance } = setup({ liveEnabled: true, runtimeControl: "ok" });
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const evidence = liveEvidence(7, { runtimeId: "runtime-a" });
    const opened = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime-a", allocationGeneration: 7, mode: "live_single_writer", capabilityEvidence: evidence })).json() as { session: { id: string; fence: number } };
    const handoff = await call(instance, "/v1/handoff", { sessionId: opened.session.id, targetRuntimeId: "runtime-b", allocationGeneration: 7, targetAllocationGeneration: 8, checkpointRevision: 1,
      targetCapabilityEvidence: liveEvidence(8, { runtimeId: "runtime-b" }) });
    const next = await handoff.json() as { session: { id: string; fence: number; allocationGeneration: number } };
    expect(handoff.status, JSON.stringify(next)).toBe(200);
    expect(next.session).toMatchObject({ fence: opened.session.fence + 1, allocationGeneration: 8 });
    const stale = await call(instance, "/v1/checkpoint", { sessionId: opened.session.id, allocationGeneration: 7, fence: opened.session.fence, baseRevision: 1, idempotencyKey: "stale-after-handoff", changes: [] });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error_code: "stale_fence" });
  });

  it("keeps live checkpoint admission closed when only the durable boundary exists without a runtime adapter", async () => {
    const namespace = {
      idFromName() { return "control-id"; },
      get() { return { async fetch() { return Response.json({ error_code: "runtime_adapter_unavailable" }, { status: 503 }); } } as Fetcher; },
    };
    const { instance, storage } = setup({ liveEnabled: true, liveVerifier: true, runtimeControlNamespace: namespace });
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const opened = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime-a", allocationGeneration: 1,
      mode: "live_single_writer", capabilityEvidence: liveEvidence(1, { runtimeId: "runtime-a" }) })).json() as { session: { id: string; fence: number } };
    const response = await call(instance, "/v1/live-checkpoint/request", {
      sessionId: opened.session.id, allocationGeneration: 1, fence: opened.session.fence,
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error_code: "runtime_adapter_unavailable" });
    expect(storage.values.has("live-checkpoint:main")).toBe(false);
  });

  it("refuses handoff while recoverable staging has not been published", async () => {
    const { instance } = setup({ liveEnabled: true });
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const opened = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime-a", allocationGeneration: 7,
      mode: "live_single_writer", capabilityEvidence: liveEvidence(7, { runtimeId: "runtime-a" }) })).json() as { session: { id: string; fence: number } };
    await call(instance, "/v1/stage", { sessionId: opened.session.id, stageId: "handoff-pending", allocationGeneration: 7, fence: opened.session.fence,
      changes: [{ path: "recover-me.txt", expectedHash: null, contentBase64: btoa("staging remains recoverable") }] });
    const response = await call(instance, "/v1/handoff", { sessionId: opened.session.id, targetRuntimeId: "runtime-b", allocationGeneration: 7, targetAllocationGeneration: 8, checkpointRevision: 1,
      drained: true, flushReceipt: { id: "flush-pending", status: "flushed", sessionId: opened.session.id, runtimeId: "runtime-a", allocationGeneration: 7, fence: opened.session.fence, revision: 1 }, targetCapabilityEvidence: liveEvidence(8, { runtimeId: "runtime-b" }) });
    expect(await response.json()).toMatchObject({ error_code: "handoff_staging_unpublished" });
    expect((await call(instance, "/v1/checkpoint", { sessionId: opened.session.id, allocationGeneration: 7, fence: opened.session.fence, baseRevision: 1, idempotencyKey: "handoff-recovery", stageId: "handoff-pending" })).status).toBe(200);
  });

  it("keeps the old writer lease when runtime drain or real flush cannot be verified", async () => {
    const { instance } = setup({ liveEnabled: true, runtimeControl: "flush_failure" });
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const opened = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime-a", allocationGeneration: 7,
      mode: "live_single_writer", capabilityEvidence: liveEvidence(7, { runtimeId: "runtime-a" }) })).json() as { session: { id: string; fence: number } };
    const handoff = await call(instance, "/v1/handoff", { sessionId: opened.session.id, targetRuntimeId: "runtime-b", allocationGeneration: 7,
      targetAllocationGeneration: 8, checkpointRevision: 1, targetCapabilityEvidence: liveEvidence(8, { runtimeId: "runtime-b" }) });
    expect(handoff.status).toBe(409);
    expect(await handoff.json()).toMatchObject({ error_code: "handoff_flush_unverified", recoverable: true });
    expect(await (await call(instance, "/v1/renew", { sessionId: opened.session.id, allocationGeneration: 7, fence: opened.session.fence })).json()).toMatchObject({ sessionId: opened.session.id, fence: opened.session.fence });
  });

  it("coalesces live checkpoint requests on a durable two-second deadline and publishes runtime sync through the checked service", async () => {
    const { instance, storage } = setup({ liveEnabled: true, runtimeControl: "ok" });
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const opened = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime-live", allocationGeneration: 2,
      mode: "live_single_writer", capabilityEvidence: liveEvidence(2, { runtimeId: "runtime-live" }) })).json() as { session: { id: string; fence: number } };
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const request = { sessionId: opened.session.id, allocationGeneration: 2, fence: opened.session.fence };
      const first = await call(instance, "/v1/live-checkpoint/request", request);
      const firstBody = await first.json() as { dueAt: number; coalescedRequests: number };
      const second = await call(instance, "/v1/live-checkpoint/request", request);
      const secondBody = await second.json() as { dueAt: number; coalescedRequests: number };
      expect(firstBody.dueAt).toBe(now + 2_000);
      expect(secondBody).toMatchObject({ dueAt: firstBody.dueAt, coalescedRequests: 2 });
      expect(storage.alarmAt).toBeLessThanOrEqual(firstBody.dueAt);

      now += 2_001;
      await instance.alarm();
      expect(await (await call(instance, "/v1/head?branch=main")).json()).toMatchObject({ head: { revision: 2 } });
      expect(await (await call(instance, "/v1/read?branch=main")).json()).toMatchObject({ entries: [{ path: "live.txt" }] });
      expect(storage.values.has("live-checkpoint:main")).toBe(false);
    } finally { vi.restoreAllMocks(); }
  });

  it("cancels oversized runtime-control responses before buffering or publishing them", async () => {
    const { instance, storage, runtimeResponseWasCancelled } = setup({ liveEnabled: true, runtimeControl: "oversized" });
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const opened = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime-live", allocationGeneration: 2,
      mode: "live_single_writer", capabilityEvidence: liveEvidence(2, { runtimeId: "runtime-live" }) })).json() as { session: { id: string; fence: number } };
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const request = { sessionId: opened.session.id, allocationGeneration: 2, fence: opened.session.fence };
      expect((await call(instance, "/v1/live-checkpoint/request", request)).status).toBe(200);
      now += 2_001;
      await instance.alarm();

      expect(runtimeResponseWasCancelled()).toBe(true);
      expect(await (await call(instance, "/v1/head?branch=main")).json()).toMatchObject({ head: { revision: 1 } });
      expect(storage.values.get("live-checkpoint:main")).toMatchObject({ failure: "runtime_sync_unverified", processing: false });
    } finally { vi.restoreAllMocks(); }
  });

  it("schedules another alarm when a live-checkpoint batch leaves more branch jobs queued", async () => {
    const { instance, storage } = setup();
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      for (let index = 0; index < 21; index++) {
        const branch = `branch-${String(index).padStart(2, "0")}`;
        storage.values.set(`live-checkpoint:${branch}`, {
          sessionId: `ws_${crypto.randomUUID()}`, branch, runtimeId: "runtime", allocationGeneration: 1,
          fence: 1, requestedAt: now, dueAt: now, requestCount: 1, idempotencyKey: `live-${index}`,
        });
      }

      await instance.alarm();

      expect(storage.values.has("live-checkpoint:branch-00")).toBe(false);
      expect(storage.values.has("live-checkpoint:branch-20")).toBe(true);
      expect(storage.alarmAt).toBeGreaterThan(now);
      expect(storage.alarmAt).toBeLessThanOrEqual(now + 1_000);
    } finally { vi.restoreAllMocks(); }
  });

  it("revokes the handoff target if runtime activation fails after the old writer is fenced", async () => {
    const { instance, storage } = setup({ liveEnabled: true, runtimeControl: "activation_failure" });
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const opened = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime-a", allocationGeneration: 7,
      mode: "live_single_writer", capabilityEvidence: liveEvidence(7, { runtimeId: "runtime-a" }) })).json() as { session: { id: string; fence: number } };
    const response = await call(instance, "/v1/handoff", { sessionId: opened.session.id, targetRuntimeId: "runtime-b", allocationGeneration: 7,
      targetAllocationGeneration: 8, checkpointRevision: 1, targetCapabilityEvidence: liveEvidence(8, { runtimeId: "runtime-b" }) });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error_code: "handoff_target_activation_failed", recoverable: true });
    expect(storage.values.get(`writer:main`)).toBeUndefined();
    const prior = [...storage.values.values()].find((value) => value && typeof value === "object" && (value as { id?: string }).id === opened.session.id) as { status: string };
    expect(prior.status).toBe("closed");
  });

  it("expires live leases, advances the fence, and rejects mutations from the prior writer", async () => {
    const { instance } = setup({ liveEnabled: true });
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const evidence = liveEvidence(7, { runtimeId: "runtime-a", allocationId: "allocation-live", templateDigest: `sha256:${"b".repeat(64)}` });
    const first = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime-a", allocationGeneration: 7, mode: "live_single_writer", capabilityEvidence: evidence })).json() as { session: { id: string; fence: number } };
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 60_001);
    try {
      expect((await call(instance, "/v1/renew", { sessionId: first.session.id, allocationGeneration: 7, fence: first.session.fence })).status).toBe(409);
      const second = await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime-b", allocationGeneration: 8, mode: "live_single_writer", capabilityEvidence: liveEvidence(8, { runtimeId: "runtime-b", verifiedAt: now + 60_001 }) });
      expect(await second.json()).toMatchObject({ session: { fence: first.session.fence + 1, allocationGeneration: 8 } });
      const stale = await call(instance, "/v1/checkpoint", { sessionId: first.session.id, allocationGeneration: 7, fence: first.session.fence, baseRevision: 1, idempotencyKey: "expired-live-write", changes: [{ path: "late.txt", expectedHash: null, contentBase64: btoa("stale") }] });
      expect(await stale.json()).toMatchObject({ error_code: "writer_lease_expired" });
      const staleStage = await call(instance, "/v1/stage", { sessionId: first.session.id, stageId: "expired-stage", allocationGeneration: 7, fence: first.session.fence,
        changes: [{ path: "late-stage.txt", expectedHash: null, contentBase64: btoa("stale") }] });
      expect(await staleStage.json()).toMatchObject({ error_code: "writer_lease_expired" });
      expect((await call(instance, "/v1/session-snapshot?sessionId=" + encodeURIComponent(first.session.id) + "&runtimeId=runtime-a&allocationGeneration=7&fence=" + first.session.fence)).status).toBe(409);
    } finally { vi.restoreAllMocks(); }
  });

  it("revokes a live session and fences subsequent virtual/provider mutation callbacks", async () => {
    const { instance } = setup({ liveEnabled: true });
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const session = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime", allocationGeneration: 3,
      mode: "live_single_writer", capabilityEvidence: liveEvidence(3, { runtimeId: "runtime" }) })).json() as { session: { id: string; fence: number } };
    expect(await (await call(instance, "/v1/revoke", { sessionId: session.session.id, allocationGeneration: 3, fence: session.session.fence })).json()).toMatchObject({ status: "revoked" });
    expect((await call(instance, "/v1/stage", { sessionId: session.session.id, stageId: "revoked-stage", allocationGeneration: 3, fence: session.session.fence, changes: [] })).status).toBe(404);
    expect(await (await call(instance, "/v1/checkpoint", { sessionId: session.session.id, allocationGeneration: 3, fence: session.session.fence, baseRevision: 1, idempotencyKey: "revoked-callback", changes: [] })).json()).toMatchObject({ error_code: "stale_fence" });
    const replacement = await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime-next", allocationGeneration: 4,
      mode: "live_single_writer", capabilityEvidence: liveEvidence(4, { runtimeId: "runtime-next" }) });
    expect(await replacement.json()).toMatchObject({ session: { fence: session.session.fence + 2 } });
  });

  it("fails closed on authority revocation while the writer process and lease are still live", async () => {
    const { instance, verificationState } = setup({ liveEnabled: true });
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const opened = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId: "runtime", allocationGeneration: 11,
      mode: "live_single_writer", capabilityEvidence: liveEvidence(11, { runtimeId: "runtime" }) })).json() as { session: { id: string; fence: number } };
    verificationState.authorized = false;
    const checkpoint = await call(instance, "/v1/checkpoint", { sessionId: opened.session.id, runtimeId: "runtime", allocationGeneration: 11,
      fence: opened.session.fence, baseRevision: 1, idempotencyKey: "revoked-authority-checkpoint",
      changes: [{ path: "late.txt", expectedHash: null, contentBase64: btoa("must not publish") }] });
    expect(await checkpoint.json()).toMatchObject({ error_code: "writer_lease_expired" });
    expect(await (await call(instance, "/v1/stage", { sessionId: opened.session.id, runtimeId: "runtime", stageId: "revoked-authority-stage",
      allocationGeneration: 11, fence: opened.session.fence, changes: [] })).json()).toMatchObject({ error_code: "writer_lease_expired" });
    expect((await call(instance, `/v1/session-snapshot?sessionId=${opened.session.id}&runtimeId=runtime&allocationGeneration=11&fence=${opened.session.fence}`)).status).toBe(409);
    expect(await (await call(instance, "/v1/renew", { sessionId: opened.session.id, allocationGeneration: 11, fence: opened.session.fence })).json()).toMatchObject({ error_code: "writer_lease_expired" });
    expect(await (await call(instance, "/v1/head?branch=main")).json()).toMatchObject({ head: { revision: 1 } });
  });

  it("reports cursor freshness from the authoritative head when a revision notification was missed", async () => {
    const { instance, storage } = setup();
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const { session } = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "reader", runtimeId: "writer", allocationGeneration: 1 })).json() as { session: { id: string } };
    await call(instance, "/v1/checkpoint", { sessionId: session.id, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: "missed-event", changes: [{ path: "fresh.txt", expectedHash: null, contentBase64: btoa("revision two") }] });
    storage.values.delete("revision:main:2");
    const response = await call(instance, "/v1/changes?branch=main&afterRevision=1");
    expect(await response.json()).toMatchObject({ head: { revision: 2 }, resetRequired: true, cursor: 1,
      freshness: { observedRevision: 2, cursorRevision: 1, stale: true, source: "authoritative_workspace_head" } });
  });

  it("serializes concurrent checkpoints so a reader sees one complete manifest", async () => {
    const { instance } = setup();
    await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    const open = async (runtimeId: string) => (await call(instance, "/v1/open", { scope, branch: "main", actorId: "user", runtimeId, allocationGeneration: 1 })).json() as Promise<{ session: { id: string } }>;
    const [{ session: first }, { session: second }] = await Promise.all([open("runtime-a"), open("runtime-b")]);
    const checkpoint = (sessionId: string, path: string) => call(instance, "/v1/checkpoint", {
      sessionId, allocationGeneration: 1, fence: 0, baseRevision: 1, idempotencyKey: `parallel-${path}`,
      changes: [{ path, expectedHash: null, contentBase64: btoa(path) }],
    });
    const outcomes = await Promise.all([checkpoint(first.id, "a.txt"), checkpoint(second.id, "b.txt")]);
    expect(outcomes.map((response) => response.status).sort()).toEqual([200, 409]);
    const reader = await call(instance, "/v1/read?branch=main");
    const observed = await reader.json() as { head: { revision: number }; entries: WorkspaceEntry[] };
    expect(observed.head.revision).toBe(2);
    expect(observed.entries).toHaveLength(1);
    expect(["a.txt", "b.txt"]).toContain(observed.entries[0]?.path);
  });
});

describe("WorkspaceCoordinatorDO worker-branch retention (D9)", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const contentKey = (hash: string) => `workspace-v1/tenant/space/project/global/content/${hash}`;
  async function init(options: { retentionEnabled?: boolean } = { retentionEnabled: true }) {
    const ctx = setup(options);
    await call(ctx.instance, "/v1/initialize", { scope, branch: "main", entries: [] });
    return ctx;
  }
  /** A worker branch with one unique file; its writer session is closed like a finished worker's. */
  async function workerBranch(instance: WorkspaceCoordinatorDO, branch: string, text?: string) {
    expect((await call(instance, "/v1/branch", { scope, sourceBranch: "main", branch })).status).toBe(200);
    if (text !== undefined) {
      const openResponse = await call(instance, "/v1/open", { scope, branch, actorId: "worker", runtimeId: `rt-${branch.replace(/[^a-z0-9]/g, "-")}`, allocationGeneration: 1 });
      const opened = await openResponse.json() as { session: { id: string; baseRevision: number } };
      if (!opened.session) throw new Error(`open failed ${openResponse.status} ${JSON.stringify(opened)}`);
      const written = await call(instance, "/v1/checkpoint", { sessionId: opened.session.id, allocationGeneration: 1, fence: 0, baseRevision: opened.session.baseRevision,
        idempotencyKey: `cp-${branch.replace(/[^a-z0-9]/g, "-")}`, changes: [{ path: "unique.txt", expectedHash: null, contentBase64: btoa(text) }] });
      expect(written.status).toBe(200);
      await call(instance, "/v1/close", { sessionId: opened.session.id });
    }
  }
  const retire = (instance: WorkspaceCoordinatorDO, branch: string, outcome: string, extra: Record<string, unknown> = {}) =>
    call(instance, "/v1/branch/retire", { scope, branch, outcome, endedAt: Date.now(), ...extra });
  const hasHead = (storage: Storage, branch: string) => storage.values.has(`head:${branch}`);
  const atDaysFromNow = (days: number) => vi.spyOn(Date, "now").mockReturnValue(Date.now() + days * DAY);

  it("records a retirement idempotently and never deletes while recording", async () => {
    const { instance, storage } = await init();
    await workerBranch(instance, "workers/a");
    const first = await retire(instance, "workers/a", "published");
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ retired: true, replay: false, outcome: "published" });
    const row = storage.values.get("worker-retire:workers/a");
    const replay = await retire(instance, "workers/a", "published");
    expect(await replay.json()).toMatchObject({ retired: true, replay: true });
    expect(storage.values.get("worker-retire:workers/a")).toEqual(row);
    expect([...storage.values.keys()].filter(key => key.startsWith("worker-retire-due:"))).toHaveLength(1);
    expect(hasHead(storage, "workers/a")).toBe(true);
  });

  it("refuses non-worker, canonical, unknown and malformed retirements", async () => {
    const { instance, storage } = await init();
    await call(instance, "/v1/branch", { scope, sourceBranch: "main", branch: "runs/task-1" });
    for (const branch of ["main", "runs/task-1", "workers/", "workersx/a"]) {
      expect((await retire(instance, branch, "ended")).status).toBe(400);
    }
    expect((await retire(instance, "workers/missing", "ended")).status).toBe(404);
    await workerBranch(instance, "workers/a");
    expect((await retire(instance, "workers/a", "deleted")).status).toBe(400);
    expect((await call(instance, "/v1/branch/retire", { scope, branch: "workers/a", outcome: "ended", endedAt: "nope" })).status).toBe(400);
    expect([...storage.values.keys()].some(key => key.startsWith("worker-retire"))).toBe(false);
  });

  it("deletes a published branch only after 7 days and an ended branch only after 30 days", async () => {
    const { instance, storage } = await init();
    await workerBranch(instance, "workers/pub");
    await workerBranch(instance, "workers/end");
    await retire(instance, "workers/pub", "published");
    await retire(instance, "workers/end", "ended");
    await instance.alarm();
    expect(hasHead(storage, "workers/pub") && hasHead(storage, "workers/end")).toBe(true);
    try {
      atDaysFromNow(6.9);
      await instance.alarm();
      expect(hasHead(storage, "workers/pub")).toBe(true);
      vi.restoreAllMocks();
      atDaysFromNow(7.1);
      await instance.alarm();
      expect(hasHead(storage, "workers/pub")).toBe(false);
      expect(storage.values.has("branch-base:workers/pub")).toBe(false);
      expect(storage.values.has("worker-retire:workers/pub")).toBe(false);
      expect(hasHead(storage, "workers/end")).toBe(true);
      vi.restoreAllMocks();
      atDaysFromNow(29.9);
      await instance.alarm();
      expect(hasHead(storage, "workers/end")).toBe(true);
      vi.restoreAllMocks();
      atDaysFromNow(30.1);
      await instance.alarm();
      expect(hasHead(storage, "workers/end")).toBe(false);
      expect(hasHead(storage, "main")).toBe(true);
    } finally { vi.restoreAllMocks(); }
  });

  it("deletes nothing when the flag is off, even long after the period", async () => {
    const { instance, storage } = await init({ retentionEnabled: false });
    await workerBranch(instance, "workers/a");
    expect((await retire(instance, "workers/a", "published")).status).toBe(200);
    try {
      atDaysFromNow(60);
      await instance.alarm();
      await instance.alarm();
    } finally { vi.restoreAllMocks(); }
    expect(hasHead(storage, "workers/a")).toBe(true);
    expect(storage.values.has("branch-base:workers/a")).toBe(true);
    expect(storage.values.has("worker-retire:workers/a")).toBe(true);
  });

  it("is blocked by an active legal hold and resumes once the hold is released", async () => {
    const { instance, storage } = await init();
    await workerBranch(instance, "workers/a");
    await retire(instance, "workers/a", "published");
    const policy = { scope, actorId: "owner-a", stagingRetentionDays: 30, reason: "Preserve project history for review." };
    expect((await call(instance, "/v1/retention/policy", { ...policy, legalHold: true })).status).toBe(200);
    try {
      atDaysFromNow(10);
      await instance.alarm();
      expect(hasHead(storage, "workers/a")).toBe(true);
      expect((await call(instance, "/v1/retention/policy", { ...policy, legalHold: false, reason: "Review concluded; resume cleanup." })).status).toBe(200);
      await instance.alarm();
      expect(hasHead(storage, "workers/a")).toBe(false);
    } finally { vi.restoreAllMocks(); }
  });

  it("keeps a branch whose head advanced after retirement", async () => {
    const { instance, storage } = await init();
    await workerBranch(instance, "workers/a");
    await retire(instance, "workers/a", "published");
    const opened = await (await call(instance, "/v1/open", { scope, branch: "workers/a", actorId: "worker", runtimeId: "rt", allocationGeneration: 1 })).json() as { session: { id: string } };
    expect((await call(instance, "/v1/checkpoint", { sessionId: opened.session.id, allocationGeneration: 1, fence: 0, baseRevision: 1,
      idempotencyKey: "later", changes: [{ path: "later.txt", expectedHash: null, contentBase64: btoa("late work") }] })).status).toBe(200);
    await call(instance, "/v1/close", { sessionId: opened.session.id });
    try {
      atDaysFromNow(40);
      await instance.alarm();
    } finally { vi.restoreAllMocks(); }
    expect(hasHead(storage, "workers/a")).toBe(true);
    expect(storage.values.get("worker-retire:workers/a")).toMatchObject({ status: "kept" });
    expect([...storage.values.keys()].some(key => key.startsWith("worker-retire-due:"))).toBe(false);
  });

  it("keeps a branch that still has an active session or a child branch", async () => {
    const { instance, storage } = await init();
    await workerBranch(instance, "workers/busy");
    await workerBranch(instance, "workers/parent");
    expect((await call(instance, "/v1/branch", { scope, sourceBranch: "workers/parent", branch: "workers/child" })).status).toBe(200);
    await call(instance, "/v1/open", { scope, branch: "workers/busy", actorId: "worker", runtimeId: "rt", allocationGeneration: 1 });
    await retire(instance, "workers/busy", "ended");
    await retire(instance, "workers/parent", "published");
    try {
      atDaysFromNow(40);
      await instance.alarm();
    } finally { vi.restoreAllMocks(); }
    expect(hasHead(storage, "workers/busy") && hasHead(storage, "workers/parent") && hasHead(storage, "workers/child")).toBe(true);
  });

  it("deletes a bounded batch per pass and re-arms the alarm while more remain", async () => {
    const { instance, storage } = await init();
    const names = Array.from({ length: 25 }, (_, index) => `workers/w${String(index).padStart(2, "0")}`);
    for (const name of names) { await workerBranch(instance, name); await retire(instance, name, "published"); }
    try {
      atDaysFromNow(8);
      await instance.alarm();
      expect(names.filter(name => hasHead(storage, name))).toHaveLength(5);
      expect(storage.alarmAt).not.toBeNull();
      expect(storage.alarmAt!).toBeLessThanOrEqual(Date.now() + 1_000);
      // A running content-GC sweep from an earlier alarm defers retention until it completes.
      for (let attempts = 0; attempts < 40 && names.some(name => hasHead(storage, name)); attempts++) await instance.alarm();
      expect(names.filter(name => hasHead(storage, name))).toHaveLength(0);
    } finally { vi.restoreAllMocks(); }
  });

  it("removes only the branch's own roots so content GC reclaims unique bytes and keeps shared bytes", async () => {
    const { instance, storage, objects } = await init();
    // The one-time legacy backfill (which preserves pre-revision history) is long complete in practice.
    await storage.put("content_gc_backfill_complete", true);
    const sharedBytes = new TextEncoder().encode("shared by main and worker");
    const sharedHash = await sha256Hex(sharedBytes);
    objects.set(contentKey(sharedHash), sharedBytes);
    // Main publishes the shared file before the worker branches from it.
    const mainSession = await (await call(instance, "/v1/open", { scope, branch: "main", actorId: "owner", runtimeId: "rt-main", allocationGeneration: 1 })).json() as { session: { id: string } };
    expect((await call(instance, "/v1/checkpoint", { sessionId: mainSession.session.id, allocationGeneration: 1, fence: 0, baseRevision: 1,
      idempotencyKey: "main-shared", changes: [{ path: "shared.txt", expectedHash: null, contentBase64: btoa("shared by main and worker") }] })).status).toBe(200);
    await call(instance, "/v1/close", { sessionId: mainSession.session.id });
    await workerBranch(instance, "workers/a", "unique worker bytes");
    const uniqueHash = await sha256Hex(new TextEncoder().encode("unique worker bytes"));
    expect(objects.has(contentKey(uniqueHash))).toBe(true);
    expect(objects.has(contentKey(sharedHash))).toBe(true);
    await retire(instance, "workers/a", "published");
    const workerHeadManifest = (storage.values.get("head:workers/a") as { manifestHash: string }).manifestHash;
    try {
      atDaysFromNow(8);
      await instance.alarm();
      expect(hasHead(storage, "workers/a")).toBe(false);
      // Every GC root of the retired branch is gone (receipts are not roots and expire by TTL).
      expect([...storage.values.keys()].filter(key => key.includes("workers/a") && !key.startsWith("expiry:") && !key.startsWith("receipt:"))).toEqual([]);
      // Bytes are untouched by retention itself.
      expect(objects.has(contentKey(uniqueHash))).toBe(true);
      expect(objects.has(`workspace-v1/tenant/space/project/global/manifests/${workerHeadManifest}.json`)).toBe(true);
      for (let attempts = 0; attempts < 40; attempts++) {
        const response = await call(instance, "/v1/gc/content", {});
        expect(response.status).toBe(200);
        if (!storage.values.has("content_gc")) break;
      }
    } finally { vi.restoreAllMocks(); }
    expect(objects.has(contentKey(uniqueHash))).toBe(false);
    expect(objects.has(contentKey(sharedHash))).toBe(true);
    expect(objects.has(`workspace-v1/tenant/space/project/global/manifests/${workerHeadManifest}.json`)).toBe(false);
    expect(await (await call(instance, "/v1/read?branch=main")).json()).toMatchObject({ entries: [{ path: "shared.txt" }] });
  });
});

describe("a new empty project (D15-10)", () => {
  it("leaves content GC to the maintenance cycle so the first write is not locked out", async () => {
    const { instance, storage } = setup();
    const before = Date.now();
    expect((await call(instance, "/v1/initialize", { scope, branch: "main", entries: [] })).ok).toBe(true);
    expect(await storage.getAlarm()).toBeGreaterThanOrEqual(before + 23 * 60 * 60 * 1000);
  });
});
