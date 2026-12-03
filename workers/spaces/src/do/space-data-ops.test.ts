import { describe, expect, it } from "vitest";
import { digestExtensionManifest, validateExtensionManifest } from "@naelao/agent-sdk";
import { signHmac } from "@naelao/crypto";
import { mintInternalToken } from "@naelao/http";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim";
import { captureSpaceArchiveObjectChunked, decodeSpaceArchive, encodeSpaceArchive, spaceArchiveChecksum, spaceArchiveKeyringFromBindings, spaceArchiveKeyVersion, verifySpaceArchiveObjectSnapshots } from "./space-backup.js";
import { SpaceDO } from "./SpaceDO.js";
import { WorkspaceCoordinatorDO } from "../../../agents/src/workspace/WorkspaceCoordinatorDO.js";

function mockR2() {
  const objects = new Map<string, { bytes: Uint8Array; etag: string; httpMetadata?: R2HTTPMetadata; customMetadata?: Record<string, string> }>();
  const uploads = new Map<string, { key: string; parts: Map<number, Uint8Array> }>();
  let failNext = false, failPutKey: string | null = null, failChunkAfter: number | null = null;
  let failPart: number | null = null, uploadedParts = 0;
  const multipart = (key: string, uploadId: string) => ({
    key, uploadId,
    async uploadPart(partNumber: number, value: Uint8Array) {
      if (failPart === partNumber) { failPart = null; throw new Error("simulated multipart outage"); }
      uploadedParts++;
      const bytes = new Uint8Array(value); uploads.get(uploadId)?.parts.set(partNumber, bytes);
      return { partNumber, etag: `part-${partNumber}-${bytes.byteLength}` };
    },
    async complete(parts: Array<{ partNumber: number }>) {
      const session = uploads.get(uploadId)!;
      const bytes = new Uint8Array(parts.reduce((sum, part) => sum + (session.parts.get(part.partNumber)?.byteLength ?? 0), 0));
      let offset = 0;
      for (const part of parts) { const chunk = session.parts.get(part.partNumber)!; bytes.set(chunk, offset); offset += chunk.byteLength; }
      const etag = `etag-${bytes.byteLength}-${key}`; objects.set(key, { bytes, etag }); uploads.delete(uploadId); return { etag };
    },
    async abort() { uploads.delete(uploadId); },
  });
  return {
    objects,
    failNextWrite() { failNext = true; },
    failNextWriteForKey(key: string) { failPutKey = key; },
    failChunkWriteAfter(successfulChunkWrites: number) { failChunkAfter = successfulChunkWrites; },
    failMultipartPart(partNumber: number) { failPart = partNumber; },
    uploadedPartCount() { return uploadedParts; },
    async put(key: string, value: Uint8Array | string | ArrayBuffer, options?: { onlyIf?: { etagDoesNotMatch?: string }; httpMetadata?: R2HTTPMetadata; customMetadata?: Record<string, string> }) { if (failNext) { failNext = false; throw new Error("simulated R2 outage"); } if (failPutKey === key) { failPutKey = null; throw new Error("simulated keyed R2 outage"); } if (key.includes(".chunks/") && failChunkAfter !== null) { if (failChunkAfter === 0) { failChunkAfter = null; throw new Error("simulated archive chunk outage"); } failChunkAfter--; } if (options?.onlyIf?.etagDoesNotMatch === "*" && objects.has(key)) return null; const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value instanceof Uint8Array ? new Uint8Array(value) : new Uint8Array(value); const etag = options?.onlyIf ? `restored-etag-${bytes.byteLength}-${key}` : `etag-${bytes.byteLength}-${key}`; objects.set(key, { bytes, etag, ...(options?.httpMetadata ? { httpMetadata: { ...options.httpMetadata } } : {}), ...(options?.customMetadata ? { customMetadata: { ...options.customMetadata } } : {}) }); return { etag }; },
    async createMultipartUpload(key: string) { const uploadId = crypto.randomUUID(); uploads.set(uploadId, { key, parts: new Map() }); return multipart(key, uploadId); },
    resumeMultipartUpload(key: string, uploadId: string) { return multipart(key, uploadId); },
    async get(key: string) { const entry = objects.get(key); return entry && { etag: entry.etag, size: entry.bytes.byteLength, ...(entry.httpMetadata ? { httpMetadata: entry.httpMetadata } : {}), ...(entry.customMetadata ? { customMetadata: entry.customMetadata } : {}), arrayBuffer: async () => entry.bytes.slice().buffer }; },
    async head(key: string) { const entry = objects.get(key); return entry && { etag: entry.etag, size: entry.bytes.byteLength }; },
    async delete(key: string | string[]) { if (Array.isArray(key)) for (const item of key) objects.delete(item); else objects.delete(key); },
    async list(options: { prefix?: string; cursor?: string; limit?: number } = {}) {
      const matching = [...objects.entries()].filter(([key]) => key.startsWith(options.prefix ?? "")).sort(([a], [b]) => a.localeCompare(b));
      const offset = Number(options.cursor ?? 0), limit = options.limit ?? 1000, selected = matching.slice(offset, offset + limit);
      const next = offset + selected.length;
      return { objects: selected.map(([key, value]) => ({ key, etag: value.etag, size: value.bytes.byteLength })), truncated: next < matching.length, cursor: next < matching.length ? String(next) : undefined };
    },
  };
}

class WorkspaceStorage {
  values = new Map<string, unknown>();
  alarm: number | null = null;
  async get<T>(key: string): Promise<T | undefined> { return this.values.get(key) as T | undefined; }
  async put(key: string, value: unknown): Promise<void> { this.values.set(key, structuredClone(value)); }
  async delete(key: string | string[]): Promise<boolean> {
    if (Array.isArray(key)) { let deleted = false; for (const item of key) deleted = this.values.delete(item) || deleted; return deleted; }
    return this.values.delete(key);
  }
  async list<T>({ prefix = "", startAfter, limit = 1000 }: { prefix?: string; startAfter?: string; limit?: number } = {}): Promise<Map<string, T>> {
    return new Map([...this.values.entries()].filter(([key]) => key.startsWith(prefix) && (!startAfter || key > startAfter))
      .sort(([left], [right]) => left.localeCompare(right)).slice(0, limit) as Array<[string, T]>);
  }
  async transaction<T>(callback: (transaction: this) => Promise<T>): Promise<T> { return callback(this); }
  async getAlarm(): Promise<number | null> { return this.alarm; }
  async setAlarm(at: number | Date): Promise<void> { this.alarm = at instanceof Date ? at.getTime() : at; }
  async deleteAlarm(): Promise<void> { this.alarm = null; }
}

function newArchiveSpace(storage: unknown, env: Record<string, unknown>): SpaceDO {
  const knowledgeWorker = env.KNOWLEDGE_WORKER ?? {
    async fetch(request: Request) {
      const url = new URL(request.url), parts = url.pathname.split("/");
      const tenantId = request.headers.get("x-naelao-tenant-id") ?? "";
      const spaceId = decodeURIComponent(parts[3] ?? "");
      if (url.pathname.endsWith("/kb/archive/export")) return Response.json({
        snapshot: { version: 1, scope: { tenantId, spaceId }, documents: [],
          omissions: { nonIndexedDocuments: 0, deletionFencedDocuments: 0 } },
      });
      if (url.pathname.endsWith("/kb/archive/preview")) return Response.json({ preview: {
        documents: { willRestore: 0, preservedCurrent: 0, blockedByDeletion: 0, requiresReindex: 0 },
        chunks: { willRestore: 0, preservedCurrent: 0 }, excludedObjectKeys: [],
      } });
      if (url.pathname.endsWith("/kb/archive/restore")) return Response.json({ restored: {
        restoredDocuments: 0, restoredChunks: 0, preservedCurrentDocuments: 0,
        blockedByDeletionDocuments: 0, requiresReindexDocuments: 0,
      } });
      return Response.json({ error_code: "not_found" }, { status: 404 });
    },
  };
  return new SpaceDO(storage as never, { ...env, KNOWLEDGE_WORKER: knowledgeWorker as never,
    KB_BUCKET: (env.KB_BUCKET ?? env.SCRIPTS_R2) as never } as never);
}

async function seedExtensionObjectArchiveInstall(storage: ReturnType<typeof createDOStorage>, secret: string) {
  const extensionId = "ext_archive_objects", version = "1.0.0", artifactSha256 = "a".repeat(64);
  const manifest = validateExtensionManifest({ id: extensionId, type: "extension", declaredPermissions: [],
    capabilityRequirements: ["extension.workflow"], gadgets: [], daemons: [], commands: [],
    resourceRequirements: [{ id: "attachments", kind: "objects", apiVersion: "1.0", scope: "project", operations: [
      { id: "get", input: { schemaVersion: "1.0", fields: { key: { type: "string", required: true, maxLength: 128 } } },
        output: { schemaVersion: "1.0", fields: { found: { type: "boolean", required: true }, dataBase64: { type: "string", maxLength: 87384 },
          contentType: { type: "string", maxLength: 128 }, size: { type: "number", required: true, minimum: 0, maximum: 65536 },
          sha256: { type: "string", maxLength: 64 } } },
        idempotency: "none", meteringUnit: "byte" },
    ], limits: { requestsPerMinute: 40, maxConcurrent: 1, maxBytesPerOperation: 128 * 1024 } }],
    bundle: { schemaVersion: "1.0", kind: "extension_bundle", id: extensionId, version, primitives: [
      { schemaVersion: "1.0", kind: "workflow", id: "resource_workflow", version, permissions: [], capabilityRequirements: [], lifecycle: {},
        executionMode: "headless", entry: "./resource.ts", steps: ["resource"], toolNames: ["extension.resource.objects"] },
    ], workerRoles: [{ id: "resource_role", principal: "project_member", invocation: "workflow_step", execution: "worker",
      entry: "./resource.ts", primitiveIds: ["resource_workflow"] }] },
  });
  const manifestJson = JSON.stringify(manifest), publisherKeyId = "b".repeat(64), publisherPayloadSha256 = "c".repeat(64);
  const hostKey = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", hostKey, new TextEncoder().encode(JSON.stringify([extensionId, version, manifestJson, artifactSha256])));
  const hostSignature = [...new Uint8Array(signature)].map(byte => byte.toString(16).padStart(2, "0")).join("");
  const manifestSha256 = await digestExtensionManifest(manifest);
  const resourceSha256 = [...new Uint8Array(await crypto.subtle.digest("SHA-256",
    new TextEncoder().encode(JSON.stringify(manifest.resourceRequirements![0]))))].map(byte => byte.toString(16).padStart(2, "0")).join("");
  storage.sql.exec("INSERT INTO projects(id,space_id,name,status) VALUES(?,?,?,'active')", "project-a", "space-a", "Project A");
  storage.sql.exec(`INSERT INTO extension_releases(extension_id,version,manifest_json,artifact_sha256,host_signature,created_by,created_at,
    publisher_id,publisher_key_id,publisher_signature,publisher_payload_sha256)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`, extensionId, version, manifestJson, artifactSha256, hostSignature, "owner-a", "2026-11-01T00:00:00.000Z",
    "pub_archive_demo", publisherKeyId, "signed-test-release", publisherPayloadSha256);
  storage.sql.exec("INSERT INTO installed_extensions(extension_id,manifest_json,installed_by,installed_at,updated_at) VALUES(?,?,?,?,?)",
    extensionId, manifestJson, "owner-a", "2026-11-01T00:00:00.000Z", "2026-11-01T00:00:00.000Z");
  storage.sql.exec(`INSERT INTO extension_instances(instance_id,extension_id,tenant_id,space_id,project_id,user_id,scope,instance_key,
    owner_key,installed_by,status,installed_at,removed_at,release_version) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  "install-object-a", extensionId, "tenant-a", "space-a", "project-a", null, "PROJECT_BOUND", "default", "project:project-a", "owner-a",
  "active", "2026-11-01T00:00:00.000Z", null, version);
  return { extensionId, version, artifactSha256, manifestSha256, resourceSha256, requirementId: "attachments", installationId: "install-object-a" };
}

function archiveAgentsWorker() {
  return { async fetch(request: Request) {
    const path = new URL(request.url).pathname;
    if (path.endsWith("/archive/export") || path.endsWith("/archive/project-settings/export")) return Response.json({ present: false });
    return Response.json({ error_code: "not_found" }, { status: 404 });
  } };
}

function workspaceCoordinator(storage: WorkspaceStorage, r2: ReturnType<typeof mockR2>, secret: string): WorkspaceCoordinatorDO {
  return new WorkspaceCoordinatorDO({ storage } as never, { PLATFORM_SECRET: secret, SCRIPTS_R2: r2 as never } as never);
}

describe("SpaceDO owner data operations", () => {
  it("keeps data-ops GET read-only, including storage history cleanup", async () => {
    const storage = createDOStorage(), secret = "space-data-ops-test-secret-long-enough";
    const space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret } as never);
    const token = await mintInternalToken(secret, "tenant-a");
    const headers = { "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token };
    const url = "https://space/data-ops?tenant_id=tenant-a&space_id=space-a";

    // Initialize the SpaceDO schema before seeding historical telemetry.
    const initialized = await space.fetch(new Request(url, { headers }));
    expect(initialized.status).toBe(200);
    storage.sql.exec(`INSERT INTO space_storage_measurements
      (id,tenant_id,space_id,allocated_bytes,measured_at) VALUES(?,?,?,?,?)`,
    "old-storage-sample", "tenant-a", "space-a", 4096, "2000-01-01T00:00:00.000Z");
    const before = storage.sql.exec<{ count: number }>(
      "SELECT COUNT(*) AS count FROM space_storage_measurements WHERE tenant_id=? AND space_id=?", "tenant-a", "space-a").toArray()[0]!.count;

    for (let index = 0; index < 3; index++) {
      const response = await space.fetch(new Request(url, { headers }));
      expect(response.status).toBe(200);
      expect(await response.json()).toHaveProperty("storage");
    }

    const after = storage.sql.exec<{ count: number }>(
      "SELECT COUNT(*) AS count FROM space_storage_measurements WHERE tenant_id=? AND space_id=?", "tenant-a", "space-a").toArray()[0]!.count;
    expect(after).toBe(before);
    expect(storage.sql.exec("SELECT id FROM space_storage_measurements WHERE id='old-storage-sample'").toArray()).toHaveLength(1);
  });

  it("snapshots bounded Project object resources and restores bytes without restoring owner grants or leases", async () => {
    const storage = createDOStorage(), secret = "space-data-ops-test-secret-long-enough", r2 = mockR2();
    const space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret, SCRIPTS_R2: r2 as never,
      AGENTS_WORKER: archiveAgentsWorker() as never } as never);
    const token = await mintInternalToken(secret, "tenant-a");
    const headers = { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token };
    const post = (body: Record<string, unknown>) => space.fetch(new Request("https://space/data-ops", { method: "POST", headers,
      body: JSON.stringify({ tenant_id: "tenant-a", space_id: "space-a", actor_id: "owner-a", ...body }) }));
    await space.fetch(new Request("https://space/data-ops?tenant_id=tenant-a&space_id=space-a", { headers }));
    const install = await seedExtensionObjectArchiveInstall(storage, secret);
    const value = new TextEncoder().encode("recoverable Project attachment");
    const contentBase64 = btoa(new TextDecoder().decode(value));
    const sha256 = [...new Uint8Array(await crypto.subtle.digest("SHA-256", value))].map(byte => byte.toString(16).padStart(2, "0")).join("");
    storage.sql.exec(`INSERT INTO extension_resource_objects
      (tenant_id,space_id,project_id,instance_id,requirement_id,object_key,content_base64,content_type,size_bytes,sha256,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, "tenant-a", "space-a", "project-a", install.installationId, install.requirementId, "attachments/readme.txt",
      contentBase64, "text/plain", value.byteLength, sha256, "2026-11-02T00:00:00.000Z", "2026-11-03T00:00:00.000Z");
    storage.sql.exec(`INSERT INTO extension_resource_grants
      (tenant_id,space_id,project_id,instance_id,extension_id,requirement_id,manifest_sha256,resource_sha256,installation_generation,
       operations_json,tables_json,status,revision,installed_by,approved_by,approved_at,updated_by,updated_at,revoked_by,revoked_at)
      VALUES(?,?,?,?,?,?,?,?,?,'["get"]','[]','approved',1,'owner-a','owner-a','2026-11-01T00:00:00.000Z','owner-a','2026-11-01T00:00:00.000Z',NULL,NULL)`,
    "tenant-a", "space-a", "project-a", install.installationId, install.extensionId, install.requirementId, install.manifestSha256,
    install.resourceSha256, 1);
    storage.sql.exec(`INSERT INTO extension_resource_operation_leases
      (lease_id,tenant_id,space_id,project_id,instance_id,requirement_id,operation_id,table_name,manifest_sha256,resource_sha256,
       installation_generation,grant_revision,status,created_at,expires_at,released_at,consumed_at)
      VALUES(?,?,?,?,?,?,'get','objects',?,?,1,1,'active','2026-11-03T00:00:00.000Z','2099-01-01T00:00:00.000Z',NULL,NULL)`,
    "lease-object-a", "tenant-a", "space-a", "project-a", install.installationId, install.requirementId, install.manifestSha256,
    install.resourceSha256);

    const exported = await post({ action: "export", request_id: "extension-object-archive" });
    expect(exported.status, JSON.stringify(await exported.clone().json())).toBe(201);
    const { archive_id: archiveId, coverage } = await exported.json() as { archive_id: string; coverage: Record<string, unknown> };
    expect(coverage).toMatchObject({ extensionResourceObjects: 1, extensionResourceObjectBytes: value.byteLength });
    const archived = await decodeSpaceArchive(r2.objects.get(`space-archives/tenant-a/space-a/${archiveId}.enc`)!.bytes,
      secret, { tenantId: "tenant-a", spaceId: "space-a", archiveId });
    expect(archived.extensionResourceSnapshotsVersion).toBe(1);
    expect(archived.extensionResourceSnapshots).toMatchObject([{ tenantId: "tenant-a", spaceId: "space-a", projectId: "project-a",
      installationId: install.installationId, extensionId: install.extensionId, releaseVersion: install.version,
      artifactSha256: install.artifactSha256, installationGeneration: 1, manifestSha256: install.manifestSha256,
      requirementId: install.requirementId, resourceSha256: install.resourceSha256, key: "attachments/readme.txt",
      contentBase64, contentType: "text/plain", size: value.byteLength, sha256 }]);
    expect(archived.tableRows).not.toHaveProperty("extension_resource_objects");
    expect(archived.tableRows).not.toHaveProperty("extension_resource_grants");
    expect(archived.tableRows).not.toHaveProperty("extension_resource_operation_leases");

    storage.sql.exec("UPDATE extension_resource_grants SET status='revoked',revision=2,revoked_by='owner-a',revoked_at='2026-11-04T00:00:00.000Z' WHERE instance_id=?", install.installationId);
    storage.sql.exec("DELETE FROM extension_resource_operation_leases WHERE lease_id=?", "lease-object-a");
    storage.sql.exec("DELETE FROM extension_resource_objects WHERE instance_id=?", install.installationId);
    const previewResponse = await post({ action: "preview_restore", archive_id: archiveId });
    expect(previewResponse.status, JSON.stringify(await previewResponse.clone().json())).toBe(200);
    const preview = await previewResponse.json() as { preview_id: string; safety_actions: { extension_resource_objects: Record<string, number> } };
    expect(preview.safety_actions.extension_resource_objects).toMatchObject({ snapshot_objects: 1, snapshot_bytes: value.byteLength,
      will_restore: 1, will_restore_bytes: value.byteLength, restored: 0, skipped_stale: 0 });

    const restored = await post({ action: "apply_restore", archive_id: archiveId, preview_id: preview.preview_id });
    expect(restored.status, JSON.stringify(await restored.clone().json())).toBe(200);
    expect(await restored.json()).toMatchObject({ safety_actions: { extension_resource_objects: {
      restored: 1, restored_bytes: value.byteLength, preserved_current: 0, skipped_stale: 0, skipped_quota: 0,
    } } });
    expect(storage.sql.exec<{ content_base64: string; size_bytes: number; created_at: string }>(
      "SELECT content_base64,size_bytes,created_at FROM extension_resource_objects WHERE instance_id=? AND object_key=?",
      install.installationId, "attachments/readme.txt").toArray()).toEqual([{ content_base64: contentBase64, size_bytes: value.byteLength, created_at: "2026-11-02T00:00:00.000Z" }]);
    expect(storage.sql.exec<{ status: string; revision: number }>("SELECT status,revision FROM extension_resource_grants WHERE instance_id=?", install.installationId).toArray())
      .toEqual([{ status: "revoked", revision: 2 }]);
    expect(storage.sql.exec("SELECT lease_id FROM extension_resource_operation_leases WHERE instance_id=?", install.installationId).toArray()).toEqual([]);
  });

  it("skips object snapshots after install generation changes or the install is absent at restore start", async () => {
    const make = async (requestId: string) => {
      const storage = createDOStorage(), secret = "space-data-ops-test-secret-long-enough", r2 = mockR2();
      const space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret, SCRIPTS_R2: r2 as never,
        AGENTS_WORKER: archiveAgentsWorker() as never } as never);
      const token = await mintInternalToken(secret, "tenant-a");
      const headers = { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token };
      const post = (body: Record<string, unknown>) => space.fetch(new Request("https://space/data-ops", { method: "POST", headers,
        body: JSON.stringify({ tenant_id: "tenant-a", space_id: "space-a", actor_id: "owner-a", ...body }) }));
      await space.fetch(new Request("https://space/data-ops?tenant_id=tenant-a&space_id=space-a", { headers }));
      const install = await seedExtensionObjectArchiveInstall(storage, secret);
      const value = new TextEncoder().encode("old generation data"), contentBase64 = btoa(new TextDecoder().decode(value));
      const sha256 = [...new Uint8Array(await crypto.subtle.digest("SHA-256", value))].map(byte => byte.toString(16).padStart(2, "0")).join("");
      storage.sql.exec(`INSERT INTO extension_resource_objects
        (tenant_id,space_id,project_id,instance_id,requirement_id,object_key,content_base64,content_type,size_bytes,sha256,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, "tenant-a", "space-a", "project-a", install.installationId, install.requirementId, "notes/old.txt",
        contentBase64, "text/plain", value.byteLength, sha256, "2026-11-02T00:00:00.000Z", "2026-11-03T00:00:00.000Z");
      const exported = await post({ action: "export", request_id: requestId });
      expect(exported.status, JSON.stringify(await exported.clone().json())).toBe(201);
      const archiveId = (await exported.json() as { archive_id: string }).archive_id;
      storage.sql.exec("DELETE FROM extension_resource_objects WHERE instance_id=?", install.installationId);
      return { storage, post, archiveId, install };
    };

    const preserved = await make("extension-object-preserved-current");
    const newerValue = new TextEncoder().encode("newer current Project value"), newerBase64 = btoa(new TextDecoder().decode(newerValue));
    const newerSha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", newerValue))].map(byte => byte.toString(16).padStart(2, "0")).join("");
    preserved.storage.sql.exec(`INSERT INTO extension_resource_objects
      (tenant_id,space_id,project_id,instance_id,requirement_id,object_key,content_base64,content_type,size_bytes,sha256,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, "tenant-a", "space-a", "project-a", preserved.install.installationId, preserved.install.requirementId,
    "notes/old.txt", newerBase64, "text/plain", newerValue.byteLength, newerSha, "2026-11-04T00:00:00.000Z", "2026-11-05T00:00:00.000Z");
    const preservedPreviewResponse = await preserved.post({ action: "preview_restore", archive_id: preserved.archiveId });
    const preservedPreview = await preservedPreviewResponse.json() as { preview_id: string; safety_actions: { extension_resource_objects: Record<string, number> } };
    expect(preservedPreviewResponse.status).toBe(200);
    expect(preservedPreview.safety_actions.extension_resource_objects).toMatchObject({ will_restore: 0, preserved_current: 1,
      preserved_current_bytes: new TextEncoder().encode("old generation data").byteLength });
    const preservedApplied = await preserved.post({ action: "apply_restore", archive_id: preserved.archiveId, preview_id: preservedPreview.preview_id });
    expect(preservedApplied.status).toBe(200);
    expect(preserved.storage.sql.exec<{ content_base64: string }>("SELECT content_base64 FROM extension_resource_objects WHERE instance_id=? AND object_key='notes/old.txt'",
      preserved.install.installationId).toArray()).toEqual([{ content_base64: newerBase64 }]);

    const quota = await make("extension-object-quota-protection");
    const oneByte = new TextEncoder().encode("x"), oneByteSha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", oneByte))]
      .map(byte => byte.toString(16).padStart(2, "0")).join("");
    for (let index = 0; index < 64; index++) quota.storage.sql.exec(`INSERT INTO extension_resource_objects
      (tenant_id,space_id,project_id,instance_id,requirement_id,object_key,content_base64,content_type,size_bytes,sha256,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, "tenant-a", "space-a", "project-a", quota.install.installationId, quota.install.requirementId,
    `quota/item-${index}.txt`, "eA==", "text/plain", 1, oneByteSha, "2026-11-04T00:00:00.000Z", "2026-11-04T00:00:00.000Z");
    const quotaPreviewResponse = await quota.post({ action: "preview_restore", archive_id: quota.archiveId });
    const quotaPreview = await quotaPreviewResponse.json() as { preview_id: string; safety_actions: { extension_resource_objects: Record<string, number> } };
    expect(quotaPreviewResponse.status).toBe(200);
    expect(quotaPreview.safety_actions.extension_resource_objects).toMatchObject({ will_restore: 0, skipped_quota: 1 });
    const quotaApplied = await quota.post({ action: "apply_restore", archive_id: quota.archiveId, preview_id: quotaPreview.preview_id });
    expect(quotaApplied.status).toBe(200);
    expect(quota.storage.sql.exec("SELECT object_key FROM extension_resource_objects WHERE instance_id=? AND object_key='notes/old.txt'",
      quota.install.installationId).toArray()).toEqual([]);

    const stale = await make("extension-object-stale-generation");
    stale.storage.sql.exec("UPDATE extension_instances SET generation=2 WHERE instance_id=?", stale.install.installationId);
    const stalePreviewResponse = await stale.post({ action: "preview_restore", archive_id: stale.archiveId });
    expect(stalePreviewResponse.status, JSON.stringify(await stalePreviewResponse.clone().json())).toBe(200);
    const stalePreview = await stalePreviewResponse.json() as { preview_id: string; safety_actions: { extension_resource_objects: Record<string, number> } };
    expect(stalePreview.safety_actions.extension_resource_objects).toMatchObject({ will_restore: 0, skipped_stale: 1 });
    const staleApplied = await stale.post({ action: "apply_restore", archive_id: stale.archiveId, preview_id: stalePreview.preview_id });
    expect(staleApplied.status).toBe(200);
    expect(stale.storage.sql.exec("SELECT object_key FROM extension_resource_objects WHERE instance_id=?", stale.install.installationId).toArray()).toEqual([]);
    expect(stale.storage.sql.exec<{ generation: number }>("SELECT generation FROM extension_instances WHERE instance_id=?", stale.install.installationId).toArray())
      .toEqual([{ generation: 2 }]);

    const absent = await make("extension-object-absent-install");
    absent.storage.sql.exec("DELETE FROM extension_instances WHERE instance_id=?", absent.install.installationId);
    const absentPreviewResponse = await absent.post({ action: "preview_restore", archive_id: absent.archiveId });
    expect(absentPreviewResponse.status, JSON.stringify(await absentPreviewResponse.clone().json())).toBe(200);
    const absentPreview = await absentPreviewResponse.json() as { preview_id: string; safety_actions: { extension_resource_objects: Record<string, number> } };
    expect(absentPreview.safety_actions.extension_resource_objects).toMatchObject({ will_restore: 0, skipped_stale: 1 });
    const absentApplied = await absent.post({ action: "apply_restore", archive_id: absent.archiveId, preview_id: absentPreview.preview_id });
    expect(absentApplied.status).toBe(200);
    expect(absent.storage.sql.exec("SELECT object_key FROM extension_resource_objects WHERE instance_id=?", absent.install.installationId).toArray()).toEqual([]);

    const erased = await make("extension-object-erased-space");
    erased.storage.sql.exec("INSERT INTO space_erasure_tombstones(tenant_id,space_id,request_id,erased_at) VALUES(?,?,?,?)",
      "tenant-a", "space-a", "erasure-a", "2026-11-06T00:00:00.000Z");
    const erasedPreview = await erased.post({ action: "preview_restore", archive_id: erased.archiveId });
    expect(erasedPreview.status).toBe(410);
    expect(erased.storage.sql.exec("SELECT object_key FROM extension_resource_objects WHERE instance_id=?", erased.install.installationId).toArray()).toEqual([]);
  });

  it("captures Knowledge rows and R2 objects and routes additive restore through Knowledge", async () => {
    const storage = createDOStorage(), secret = "space-data-ops-test-secret-long-enough", r2 = mockR2(), kb = mockR2();
    const content = "recoverable Knowledge text";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
    const contentHash = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
    const docId = "doc-archive-1", prefix = `kb/space-a/_space/${docId}/`;
    const objectReferences = [
      { key: `${prefix}chunk_0.json`, etag: `etag-2-${prefix}chunk_0.json`, size: 2 },
      { key: `${prefix}chunk_0.txt`, etag: `etag-${new TextEncoder().encode(content).byteLength}-${prefix}chunk_0.txt`, size: new TextEncoder().encode(content).byteLength },
    ];
    await kb.put(objectReferences[0]!.key, "{}" as never);
    await kb.put(objectReferences[1]!.key, content as never);
    const snapshot = { version: 1, scope: { tenantId: "tenant-a", spaceId: "space-a" },
      documents: [{ id: docId, tenant_id: "tenant-a", space_id: "space-a", project_id: null, title: "Guide", source_url: null,
        content_type: "text", status: "indexed", chunk_count: 1, required_role_rank: 20, allowed_user_ids_json: "[\"user-a\"]",
        created_at: new Date().toISOString(), updated_at: new Date().toISOString(), chunks: [{
          id: `${docId}_chunk_0`, tenant_id: "tenant-a", space_id: "space-a", project_id: "_space", document_id: docId,
          chunk_index: 0, content, content_hash: contentHash, visibility: "space", required_role_rank: 20,
          source_freshness: new Date().toISOString(), heading_path: "[]", r2_key: `${prefix}chunk_0.txt`,
          byte_start: 0, byte_end: new TextEncoder().encode(content).byteLength, line_start: 1, line_end: 1,
          created_at: new Date().toISOString(), deleted_at: null,
        }], objectReferences }], omissions: { nonIndexedDocuments: 0, deletionFencedDocuments: 0 } };
    const knowledgeCalls: string[] = [];
    const knowledgeWorker = { async fetch(request: Request) {
      const path = new URL(request.url).pathname;
      knowledgeCalls.push(path);
      if (path.endsWith("/kb/archive/export")) return Response.json({ snapshot });
      if (path.endsWith("/kb/archive/preview")) return Response.json({ preview: {
        documents: { willRestore: 1, preservedCurrent: 0, blockedByDeletion: 0, requiresReindex: 1 },
        chunks: { willRestore: 1, preservedCurrent: 0 }, excludedObjectKeys: [],
      } });
      if (path.endsWith("/kb/archive/restore")) return Response.json({ restored: {
        restoredDocuments: 1, restoredChunks: 1, preservedCurrentDocuments: 0,
        blockedByDeletionDocuments: 0, requiresReindexDocuments: 1,
      } });
      return Response.json({ error_code: "not_found" }, { status: 404 });
    } };
    const space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret, SCRIPTS_R2: r2 as never,
      KB_BUCKET: kb as never, KNOWLEDGE_WORKER: knowledgeWorker as never } as never);
    const token = await mintInternalToken(secret, "tenant-a");
    const headers = { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token };
    const post = (body: Record<string, unknown>) => space.fetch(new Request("https://space/data-ops", { method: "POST", headers,
      body: JSON.stringify({ tenant_id: "tenant-a", space_id: "space-a", actor_id: "owner-a", ...body }) }));
    await space.fetch(new Request("https://space/data-ops?tenant_id=tenant-a&space_id=space-a", { headers }));
    const exported = await post({ action: "export", request_id: "knowledge-archive-1" });
    expect(exported.status).toBe(201);
    const archive = await exported.json() as { archive_id: string; coverage: { knowledgeDocuments?: number; knowledgeChunks?: number } };
    expect(archive.coverage).toMatchObject({ knowledgeDocuments: 1, knowledgeChunks: 1 });
    const archivedPayload = await decodeSpaceArchive(r2.objects.get(`space-archives/tenant-a/space-a/${archive.archive_id}.enc`)!.bytes,
      secret, { tenantId: "tenant-a", spaceId: "space-a", archiveId: archive.archive_id });
    expect(archivedPayload.tableRows).not.toHaveProperty("kb_documents");
    expect(archivedPayload.knowledgeSnapshot?.documents).toHaveLength(1);
    await kb.delete(objectReferences.map(reference => reference.key));
    const previewResponse = await post({ action: "preview_restore", archive_id: archive.archive_id });
    expect(previewResponse.status).toBe(200);
    const preview = await previewResponse.json() as { preview_id: string; knowledge_data?: { vectors_require_reindex: number } };
    expect(preview.knowledge_data?.vectors_require_reindex).toBe(1);
    const restored = await post({ action: "apply_restore", archive_id: archive.archive_id, preview_id: preview.preview_id });
    expect(restored.status).toBe(200);
    expect(await kb.head(objectReferences[0]!.key)).toBeTruthy();
    expect(knowledgeCalls.map(path => path.split("/").at(-1))).toEqual(["export", "preview", "preview", "restore"]);
    expect(await restored.json()).toMatchObject({ safety_actions: { knowledge: { restoredDocuments: 1, requiresReindexDocuments: 1 } } });
  });

  it("captures and previews signed MicroApp data only for the exact pinned installation", async () => {
    const storage = createDOStorage(), secret = "space-data-ops-test-secret-long-enough", r2 = mockR2();
    const extensionId = "ext_archive_demo", version = "1.0.0", artifactSha256 = "a".repeat(64);
    const manifest = { id: extensionId, type: "extension", declaredPermissions: [], capabilityRequirements: ["extension.canvas"],
      gadgets: [], daemons: [], commands: [], bundle: { schemaVersion: "1.0", kind: "extension_bundle", id: extensionId, version,
        primitives: [{ schemaVersion: "1.0", kind: "canvas", id: "archive_canvas", version, permissions: [], capabilityRequirements: [], lifecycle: {},
          layout: "DualPane.DataGrid", component: "./archive.html", dynamicPage: false }] } };
    const manifestSha256 = await digestExtensionManifest(validateExtensionManifest(manifest));
    const manifestJson = JSON.stringify(manifest);
    const calls: Array<{ path: string; actor: string }> = [];
    const microAppNamespace = {
      idFromName(name: string) { return name as unknown as DurableObjectId; },
      get(id: DurableObjectId) { return { async fetch(request: Request) {
        const path = new URL(request.url).pathname, actor = String(id);
        calls.push({ path, actor });
        if (path === "/internal/archive/export") {
          const body = await request.json() as { scope: Record<string, unknown> };
          return Response.json({ present: true, snapshot: { version: 1, createdAt: new Date().toISOString(), scope: body.scope, tables: [] } });
        }
        if (path === "/internal/archive/preview") return Response.json({ preview: { inserted: {}, skipped: {} }, restore_mode: "idempotent_merge_missing_rows" });
        if (path === "/internal/archive/restore") return Response.json({ inserted: {}, skipped: {}, replayed: false });
        return Response.json({ error_code: "not_found" }, { status: 404 });
      } }; },
    };
    const space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret, SCRIPTS_R2: r2 as never,
      MICRO_APP_DO: microAppNamespace as never } as never);
    const token = await mintInternalToken(secret, "tenant-a");
    const headers = { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token };
    const post = (body: Record<string, unknown>) => space.fetch(new Request("https://space/data-ops", { method: "POST", headers,
      body: JSON.stringify({ tenant_id: "tenant-a", space_id: "space-a", actor_id: "owner-a", ...body }) }));
    await space.fetch(new Request("https://space/data-ops?tenant_id=tenant-a&space_id=space-a", { headers }));
    storage.sql.exec("INSERT INTO extension_releases(extension_id,version,manifest_json,artifact_sha256,host_signature,created_by,created_at) VALUES(?,?,?,?,?,?,?)",
      extensionId, version, manifestJson, artifactSha256, "b".repeat(64), "owner-a", "2026-01-01T00:00:00.000Z");
    storage.sql.exec("INSERT INTO installed_extensions(extension_id,manifest_json,installed_by,installed_at,updated_at) VALUES(?,?,?,?,?)",
      extensionId, manifestJson, "owner-a", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
    storage.sql.exec(`INSERT INTO extension_instances(instance_id,extension_id,tenant_id,space_id,project_id,user_id,scope,instance_key,
      owner_key,installed_by,status,installed_at,removed_at,release_version) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    "install-a", extensionId, "tenant-a", "space-a", null, null, "SPACE_SHARED", "default", "owner-a", "owner-a", "active",
    "2026-01-01T00:00:00.000Z", null, version);
    storage.sql.exec(`INSERT INTO extension_instances(instance_id,extension_id,tenant_id,space_id,project_id,user_id,scope,instance_key,
      owner_key,installed_by,status,installed_at,removed_at,release_version) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    "install-private", extensionId, "tenant-a", "space-a", null, "user-a", "SPACE_USER", "private", "owner-a", "owner-a", "active",
    "2026-01-01T00:00:00.000Z", null, version);

    const exported = await post({ action: "export", request_id: "micro-app-archive-export" });
    expect(exported.status, JSON.stringify(await exported.clone().json())).toBe(201);
    const { archive_id: archiveId, coverage } = await exported.json() as { archive_id: string; coverage: Record<string, unknown> };
    expect(coverage).toMatchObject({ version: 1, kind: "full", signedMicroAppActors: 1,
      microAppOmissions: { privateScopeInstallations: 1, unsupportedInstallations: 0, uninitializedActors: 0 } });
    const archive = await decodeSpaceArchive(r2.objects.get(`space-archives/tenant-a/space-a/${archiveId}.enc`)!.bytes,
      secret, { tenantId: "tenant-a", spaceId: "space-a", archiveId });
    expect(archive.microAppSnapshotsVersion).toBe(1);
    expect(archive.microAppSnapshots).toHaveLength(1);
    expect(archive.microAppSnapshots?.[0]?.scope).toEqual({ tenantId: "tenant-a", spaceId: "space-a", projectId: null,
      installationId: "install-a", extensionId, releaseVersion: version, artifactSha256, manifestSha256,
      appId: "archive_canvas", gadgetScope: "SPACE_SHARED" });
    expect(archive.microAppArchiveOmissions).toEqual({ privateScopeInstallations: 1, unsupportedInstallations: 0, uninitializedActors: 0 });
    const listed = await space.fetch(new Request("https://space/data-ops?tenant_id=tenant-a&space_id=space-a", { headers }));
    const archiveRecord = ((await listed.json()) as { archives: Array<{ archive_id: string; coverage: Record<string, unknown> | null }> }).archives
      .find(item => item.archive_id === archiveId);
    expect(archiveRecord?.coverage).toEqual(coverage);
    expect(calls.map(call => call.path)).toEqual(["/internal/archive/export"]);
    expect(calls[0]?.actor).toContain("space:space-a");

    const previewResponse = await post({ action: "preview_restore", archive_id: archiveId });
    expect(previewResponse.status, JSON.stringify(await previewResponse.clone().json())).toBe(200);
    const preview = await previewResponse.json() as { preview_id: string; micro_app_data: { snapshots: number; omissions: { privateScopeInstallations: number } } };
    expect(preview.micro_app_data).toMatchObject({ snapshots: 1, omissions: { privateScopeInstallations: 1 } });
    expect(calls.map(call => call.path)).toEqual(["/internal/archive/export", "/internal/archive/preview"]);
    const applied = await post({ action: "apply_restore", archive_id: archiveId, preview_id: preview.preview_id });
    expect(applied.status, JSON.stringify(await applied.clone().json())).toBe(200);
    expect(await applied.json()).toMatchObject({ safety_actions: { micro_app_data: { snapshots: 1, completed: 1, restored_rows: 0 } } });
    expect(calls.map(call => call.path)).toEqual(["/internal/archive/export", "/internal/archive/preview", "/internal/archive/preview", "/internal/archive/restore"]);
    storage.sql.exec("UPDATE extension_instances SET status='removed' WHERE instance_id=?", "install-a");
    const unavailable = await post({ action: "preview_restore", archive_id: archiveId });
    expect(unavailable.status).toBe(409);
    expect(await unavailable.json()).toMatchObject({ error_code: "archive_micro_app_installation_unavailable" });
    expect(calls.map(call => call.path)).toEqual(["/internal/archive/export", "/internal/archive/preview", "/internal/archive/preview", "/internal/archive/restore"]);

    const ownerArchiveKey = `space-archives/tenant-a/space-a/${archiveId}.enc`;
    const ownerArchiveObject = r2.objects.get(ownerArchiveKey)!;
    const privateScopeArchive = structuredClone(archive);
    privateScopeArchive.microAppSnapshots = [structuredClone(archive.microAppSnapshots![0]!)];
    privateScopeArchive.microAppSnapshots[0]!.scope = { ...privateScopeArchive.microAppSnapshots[0]!.scope,
      projectId: null, gadgetScope: "USER_PRIVATE", userId: "user-a" };
    ownerArchiveObject.bytes = (await encodeSpaceArchive(privateScopeArchive, secret)).bytes;
    storage.sql.exec("UPDATE space_archive_records SET checksum=? WHERE archive_id=?", await spaceArchiveChecksum(privateScopeArchive), archiveId);
    const rejectsPrivateUserData = await post({ action: "preview_restore", archive_id: archiveId });
    expect(rejectsPrivateUserData.status).toBe(422);
    expect(await rejectsPrivateUserData.json()).toMatchObject({ error_code: "archive_micro_app_snapshot_invalid" });
  });

  it("exports only the authenticated user's active user-scoped MicroApp actor archives", async () => {
    const storage = createDOStorage(), secret = "product-user-micro-app-archive-secret-long-enough";
    const extensionId = "ext_private_data", version = "1.0.0", artifactSha256 = "c".repeat(64);
    const manifest = { id: extensionId, type: "extension", declaredPermissions: [], capabilityRequirements: ["extension.canvas"],
      gadgets: [{ id: "private_notes", name: "Private notes", viewportComponent: "./private-notes.ts", scope: "USER_PRIVATE",
        gadgetTier: 1, defaultSchemaSql: "CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY)" }], daemons: [], commands: [],
      bundle: { schemaVersion: "1.0", kind: "extension_bundle", id: extensionId, version,
        primitives: [{ schemaVersion: "1.0", kind: "canvas", id: "archive_canvas", version, permissions: [],
          capabilityRequirements: [], lifecycle: {}, layout: "DualPane.DataGrid", component: "./archive.html", dynamicPage: false }] } };
    const manifestJson = JSON.stringify(validateExtensionManifest(manifest));
    const manifestSha256 = await digestExtensionManifest(validateExtensionManifest(manifest));
    const hostSignature = await signHmac(JSON.stringify([extensionId, version, manifestJson, artifactSha256]), secret);
    const publisherKeyId = "d".repeat(64), publisherId = "pub_private_test";
    const platformDb = { prepare(sql: string) { return { bind(...values: unknown[]) { return { async first() {
      if (!sql.includes("extension_publisher_keys")) return null;
      return values[0] === "tenant-a" && values[1] === "space-a" && values[2] === publisherId && values[3] === publisherKeyId
        ? { active: 1 } : null;
    } }; } }; } };
    const actorCalls: string[] = [], restoreReceipts = new Set<string>();
    const microAppNamespace = {
      idFromName(name: string) { return name as unknown as DurableObjectId; },
      get(id: DurableObjectId) { return { async fetch(request: Request) {
        const path = new URL(request.url).pathname;
        actorCalls.push(path);
        if (path === "/internal/archive/export") {
          const body = await request.json() as { scope: Record<string, unknown> };
          return Response.json({ present: true, snapshot: { version: 1, createdAt: new Date().toISOString(), scope: body.scope, tables: [] } });
        }
        if (path === "/internal/archive/preview") return Response.json({ preview: { inserted: { notes: 1 }, skipped: { notes: 2 } } });
        if (path === "/internal/archive/restore") {
          const body = await request.json() as { restoreId: string };
          const replayed = restoreReceipts.has(body.restoreId);
          restoreReceipts.add(body.restoreId);
          return Response.json({ inserted: { notes: replayed ? 0 : 1 }, skipped: { notes: 2 }, replayed });
        }
        return Response.json({ error_code: "not_found" }, { status: 404 });
      } }; },
    };
    const space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret, PLATFORM_DB: platformDb as never,
      MICRO_APP_DO: microAppNamespace as never } as never);
    const token = await mintInternalToken(secret, "tenant-a");
    const headers = { "x-naelao-tenant-id": "tenant-a", "x-naelao-user-id": "user-a", "x-naelao-internal-token": token };
    await space.fetch(new Request("https://space/data-ops?tenant_id=tenant-a&space_id=space-a", { headers }));
    storage.sql.exec(`INSERT INTO extension_releases(extension_id,version,manifest_json,artifact_sha256,host_signature,created_by,created_at,
      publisher_id,publisher_key_id,publisher_signature,publisher_payload_sha256)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`, extensionId, version, manifestJson, artifactSha256, hostSignature, "owner-a", "2026-01-01T00:00:00.000Z",
      publisherId, publisherKeyId, "publisher-signature", "e".repeat(64));
    storage.sql.exec("INSERT INTO installed_extensions(extension_id,manifest_json,installed_by,installed_at,updated_at) VALUES(?,?,?,?,?)",
      extensionId, manifestJson, "owner-a", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
    storage.sql.exec(`INSERT INTO extension_instances(instance_id,extension_id,tenant_id,space_id,project_id,user_id,scope,instance_key,
      owner_key,installed_by,status,installed_at,removed_at,release_version) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      "install-user-a", extensionId, "tenant-a", "space-a", null, "user-a", "SPACE_USER", "default", "owner-a", "owner-a", "active",
      "2026-01-01T00:00:00.000Z", null, version);

    const call = (userId: string, requestToken = token) => space.fetch(new Request(
      "https://space/product-user-micro-app-archives?tenant_id=tenant-a&space_id=space-a",
      { headers: { ...headers, "x-naelao-user-id": userId, "x-naelao-internal-token": requestToken } }));
    const own = await call("user-a");
    expect(own.status, JSON.stringify(await own.clone().json())).toBe(200);
    const data = await own.json() as { snapshots: Array<{ scope: Record<string, unknown> }>; omissions: Record<string, number> };
    expect(data.snapshots).toHaveLength(1);
    expect(data.snapshots[0]?.scope).toMatchObject({ tenantId: "tenant-a", spaceId: "space-a", projectId: null,
      installationId: "install-user-a", extensionId, releaseVersion: version, artifactSha256, manifestSha256,
      appId: "private_notes", gadgetScope: "USER_PRIVATE", userId: "user-a" });
    expect(data.omissions).toEqual({ uninitializedActors: 0, unsupportedInstallations: 0 });
    expect(actorCalls).toEqual(["/internal/archive/export"]);

    const snapshot = data.snapshots[0]!;
    const previewResponse = await space.fetch(new Request("https://space/product-user-micro-app-archives/preview?tenant_id=tenant-a&space_id=space-a", {
      method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ snapshots: [snapshot] }),
    }));
    expect(previewResponse.status, JSON.stringify(await previewResponse.clone().json())).toBe(200);
    const preview = await previewResponse.json() as { preview_id: string; results: Array<{ would_insert_rows: number; would_preserve_rows: number }> };
    expect(preview.results).toEqual([{ installation_id: "install-user-a", project_id: null, app_id: "private_notes",
      would_insert_rows: 1, would_preserve_rows: 2 }]);
    const apply = () => space.fetch(new Request("https://space/product-user-micro-app-archives/restore?tenant_id=tenant-a&space_id=space-a", {
      method: "POST", headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ preview_id: preview.preview_id, snapshots: [snapshot] }),
    }));
    const restored = await apply();
    expect(restored.status, JSON.stringify(await restored.clone().json())).toBe(200);
    expect(await restored.json()).toMatchObject({ status: "applied", replayed: false,
      results: [{ installation_id: "install-user-a", app_id: "private_notes", inserted_rows: 1, preserved_rows: 2, replayed: false }] });
    const replay = await apply();
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ status: "applied", replayed: true,
      results: [{ inserted_rows: 0, preserved_rows: 2, replayed: true }] });
    expect(actorCalls).toEqual(["/internal/archive/export", "/internal/archive/preview",
      "/internal/archive/restore", "/internal/archive/restore"]);

    const wrongInstall = structuredClone(snapshot);
    wrongInstall.scope.installationId = "other-installation";
    const crossInstall = await space.fetch(new Request("https://space/product-user-micro-app-archives/preview?tenant_id=tenant-a&space_id=space-a", {
      method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ snapshots: [wrongInstall] }),
    }));
    expect(crossInstall.status).toBe(409);
    const wrongUser = structuredClone(snapshot);
    wrongUser.scope.userId = "user-b";
    const crossUser = await space.fetch(new Request("https://space/product-user-micro-app-archives/preview?tenant_id=tenant-a&space_id=space-a", {
      method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ snapshots: [wrongUser] }),
    }));
    expect(crossUser.status).toBe(422);

    const other = await call("user-b");
    expect(await other.json()).toEqual({ snapshots: [], omissions: { uninitializedActors: 0, unsupportedInstallations: 0 } });
    expect(actorCalls).toHaveLength(4);
    const forbidden = await call("user-a", "invalid");
    expect(forbidden.status).toBe(403);
    const userHashBytes = await crypto.subtle.digest("SHA-256",
      new TextEncoder().encode(JSON.stringify(["product-user-micro-app-user-v1", "tenant-a", "space-a", "user-a"])));
    const userHash = [...new Uint8Array(userHashBytes)].map(byte => byte.toString(16).padStart(2, "0")).join("");
    storage.sql.exec(`INSERT INTO product_user_micro_app_uninstalls
      (tenant_id,space_id,user_key_sha256,owner_installation_id,user_installation_id,app_id,gadget_scope,status,created_at,completed_at)
      VALUES(?,?,?,?,?,?,'USER_PRIVATE','pending',?,NULL)`, "tenant-a", "space-a", userHash, "owner-install", "install-user-a",
      "private_notes", Date.now());
    const exportDuringUninstall = await call("user-a");
    expect(exportDuringUninstall.status).toBe(409);
    const previewDuringUninstall = await space.fetch(new Request("https://space/product-user-micro-app-archives/preview?tenant_id=tenant-a&space_id=space-a", {
      method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ snapshots: [snapshot] }),
    }));
    expect(previewDuringUninstall.status).toBe(410);

    storage.sql.exec("UPDATE product_user_micro_app_uninstalls SET status='complete',completed_at=? WHERE tenant_id=? AND space_id=? AND user_key_sha256=?",
      Date.now(), "tenant-a", "space-a", userHash);
    storage.sql.exec("UPDATE extension_instances SET status='removed',user_id=NULL WHERE instance_id=?", "install-user-a");
    const removed = await call("user-a");
    expect(await removed.json()).toEqual({ snapshots: [], omissions: { uninitializedActors: 0, unsupportedInstallations: 0 } });
    const restoreAfterRemoval = await apply();
    expect(restoreAfterRemoval.status).toBe(410);
    expect(actorCalls).toHaveLength(4);
  });

  it("purges local Space data, keeps a durable erasure tombstone, and rejects later writes and restores", async () => {
    const storage = createDOStorage(), secret = "space-data-ops-test-secret-long-enough", r2 = mockR2();
    const space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret, SCRIPTS_R2: r2 as never } as never);
    const token = await mintInternalToken(secret, "tenant-a");
    const headers = { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token };
    const dataOps = (action: string) => space.fetch(new Request("https://space/data-ops", {
      method: "POST", headers, body: JSON.stringify({ tenant_id: "tenant-a", space_id: "space-a", actor_id: "owner-a", action, request_id: "erasure-archive" }),
    }));
    await space.fetch(new Request("https://space/data-ops?tenant_id=tenant-a&space_id=space-a", { headers }));
    storage.sql.exec(`INSERT INTO extension_settings_audit_events(
      event_id,tenant_id,space_id,project_id,instance_id,extension_id,instance_scope,actor_id,actor_role,
      prior_revision,new_revision,schema_version,changed_field_ids_json,created_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, "audit-a", "tenant-a", "space-a", "project-a", "installation-a", "extension-a", "PROJECT_BOUND",
      "owner-a", "owner", 0, 1, 1, JSON.stringify(["greeting"]), "2026-01-01T00:00:00.000Z");
    storage.sql.exec("INSERT INTO sessions (id,space_id,tenant_id) VALUES (?,?,?)", "session-a", "space-a", "tenant-a");
    storage.sql.exec("INSERT INTO messages (id,session_id,role,content,created_at) VALUES (?,?,?,?,?)", "message-a", "session-a", "user", "personal content", "2026-01-01T00:00:00.000Z");
    const archived = await dataOps("export");
    expect(archived.status).toBe(201);
    const archive = await archived.json() as { archive_id: string };
    const archiveKey = `space-archives/tenant-a/space-a/${archive.archive_id}.enc`;
    expect(r2.objects.has(archiveKey)).toBe(true);

    const erase = (requestId: string) => space.fetch(new Request("https://space/internal/data-erasure", {
      method: "DELETE", headers, body: JSON.stringify({ tenant_id: "tenant-a", space_id: "space-a", request_id: requestId }),
    }));
    const response = await erase("erase-request-a");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ erased: true, tenant_id: "tenant-a", space_id: "space-a", request_id: "erase-request-a", replayed: false });
    expect(storage.sql.exec("SELECT id FROM messages").toArray()).toHaveLength(0);
    expect(storage.sql.exec("SELECT id FROM sessions").toArray()).toHaveLength(0);
    expect(storage.sql.exec("SELECT event_id FROM extension_settings_audit_events").toArray()).toHaveLength(0);
    expect(storage.sql.exec("SELECT archive_id FROM space_archive_records").toArray()).toHaveLength(0);
    expect(storage.sql.exec("SELECT tenant_id,space_id,request_id FROM space_erasure_tombstones").toArray()).toEqual([
      { tenant_id: "tenant-a", space_id: "space-a", request_id: "erase-request-a" },
    ]);
    expect(r2.objects.has(archiveKey)).toBe(true); // The workflow performs the retryable prefix sweep after this tombstone.

    expect((await dataOps("preview_restore")).status).toBe(410);
    const directWriter = await space.fetch(new Request("https://space/internal/domain-glossary?space_id=space-a", {
      method: "POST", headers, body: JSON.stringify({ space_id: "space-a", actor_id: "owner-a", entry: { term: "x", meaning: "y" } }),
    }));
    expect(directWriter.status).toBe(410);
    expect(await erase("erase-request-a").then(result => result.json())).toMatchObject({ replayed: true });
    expect((await erase("different-request")).status).toBe(409);
  });

  it("previews retention, requires an exact archive when configured, then deletes only selected messages", async () => {
    const storage = createDOStorage(), secret = "space-data-ops-test-secret-long-enough";
    const r2 = mockR2();
    const space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret, SCRIPTS_R2: r2 as never } as never);
    const token = await mintInternalToken(secret, "tenant-a");
    const post = (body: Record<string, unknown>) => space.fetch(new Request("https://space/data-ops", { method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token }, body: JSON.stringify({ tenant_id: "tenant-a", space_id: "space-a", actor_id: "owner-a", ...body }) }));
    await space.fetch(new Request("https://space/data-ops?tenant_id=tenant-a&space_id=space-a", { headers: { "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token } }));
    storage.sql.exec("INSERT INTO sessions (id,space_id,tenant_id) VALUES (?,?,?)", "session-a", "space-a", "tenant-a");
    storage.sql.exec("INSERT INTO sessions (id,space_id,tenant_id) VALUES (?,?,?)", "session-held", "space-a", "tenant-a");
    storage.sql.exec("INSERT INTO sessions (id,space_id,tenant_id) VALUES (?,?,?)", "session-b", "space-b", "tenant-a");
    storage.sql.exec("INSERT INTO messages (id,session_id,role,content,created_at) VALUES (?,?,?,?,?)", "old-a", "session-a", "user", "old text", "2020-01-01T00:00:00.000Z");
    storage.sql.exec("INSERT INTO messages (id,session_id,role,content,created_at) VALUES (?,?,?,?,?)", "old-held", "session-held", "user", "held text", "2020-01-01T00:00:00.000Z");
    storage.sql.exec("INSERT INTO messages (id,session_id,role,content,created_at) VALUES (?,?,?,?,?)", "old-b", "session-b", "user", "other space", "2020-01-01T00:00:00.000Z");
    expect((await post({ action: "configure", message_retention_days: 30, archive_before_delete: true })).status).toBe(200);
    expect((await post({ action: "set_retention_hold", session_id: "session-held", held: true })).status).toBe(200);
    const preview = await post({ action: "preview_retention" });
    const previewBody = await preview.json() as { preview_id: string; message_count: number; held_message_count_excluded: number };
    expect(previewBody.message_count).toBe(1);
    expect(previewBody.held_message_count_excluded).toBe(1);
    expect(storage.sql.exec("SELECT id FROM messages WHERE id='old-a'").toArray()).toHaveLength(1);
    expect((await post({ action: "apply_retention", preview_id: previewBody.preview_id })).status).toBe(409);
    const archivedResponse = await post({ action: "export", kind: "retention_messages", request_id: "retention-1", preview_id: previewBody.preview_id });
    expect(archivedResponse.status).toBe(201);
    const archived = await archivedResponse.json() as { archive_id: string };
    const archiveKey = `space-archives/tenant-a/space-a/${archived.archive_id}.enc`;
    const archiveObject = r2.objects.get(archiveKey)!;
    const originalArchiveBytes = archiveObject.bytes.slice();
    archiveObject.bytes[archiveObject.bytes.length - 1] ^= 1;
    expect((await post({ action: "apply_retention", preview_id: previewBody.preview_id })).status).toBe(409);
    expect(storage.sql.exec("SELECT id FROM messages WHERE id='old-a'").toArray()).toHaveLength(1);
    archiveObject.bytes = originalArchiveBytes;
    expect((await post({ action: "apply_retention", preview_id: previewBody.preview_id })).status).toBe(200);
    expect(storage.sql.exec("SELECT id FROM messages WHERE id='old-a'").toArray()).toHaveLength(0);
    expect(storage.sql.exec("SELECT id FROM messages WHERE id='old-b'").toArray()).toHaveLength(1);
    expect(storage.sql.exec("SELECT id FROM messages WHERE id='old-held'").toArray()).toHaveLength(1);
    expect(storage.sql.exec("SELECT id FROM sessions WHERE id='session-a'").toArray()).toHaveLength(1);
    expect(storage.sql.exec("SELECT action FROM space_retention_events WHERE action='retention_applied'").toArray()).toHaveLength(1);
  });

  it("exports encrypted state, verifies same-Space restore, and replays idempotently", async () => {
    const storage = createDOStorage(), secret = "space-data-ops-test-secret-long-enough", r2 = mockR2();
    let space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret, SCRIPTS_R2: r2 as never } as never);
    const token = await mintInternalToken(secret, "tenant-a");
    const post = (body: Record<string, unknown>) => space.fetch(new Request("https://space/data-ops", { method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token }, body: JSON.stringify({ tenant_id: "tenant-a", space_id: "space-a", actor_id: "owner-a", ...body }) }));
    await space.fetch(new Request("https://space/data-ops?tenant_id=tenant-a&space_id=space-a", { headers: { "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token } }));
    storage.sql.exec("INSERT INTO sessions (id,space_id,tenant_id) VALUES (?,?,?)", "session-a", "space-a", "tenant-a");
    storage.sql.exec("INSERT INTO messages (id,session_id,role,content,created_at) VALUES (?,?,?,?,?)", "message-a", "session-a", "user", "preserved", "2020-01-01T00:00:00.000Z");
    const exported = await post({ action: "export", request_id: "full-1" });
    const archive = await exported.json() as { archive_id: string };
    expect(exported.status).toBe(201);
    space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret, SCRIPTS_R2: r2 as never } as never);
    const replayed = await post({ action: "export", request_id: "full-1" });
    expect(replayed.status).toBe(200);
    expect(await replayed.json()).toMatchObject({ archive_id: archive.archive_id, replayed: true });
    const firstPreview = await post({ action: "preview_restore", archive_id: archive.archive_id });
    expect(firstPreview.status, JSON.stringify(await firstPreview.clone().json())).toBe(200);
    const previewResponse = await post({ action: "preview_restore", archive_id: archive.archive_id });
    const preview = await previewResponse.json() as { preview_id: string };
    storage.sql.exec("DELETE FROM messages WHERE id='message-a'");
    const applied = await post({ action: "apply_restore", archive_id: archive.archive_id, preview_id: preview.preview_id });
    expect(applied.status, JSON.stringify(await applied.clone().json())).toBe(200);
    expect(storage.sql.exec<{ content: string }>("SELECT content FROM messages WHERE id='message-a'").toArray()[0]?.content).toBe("preserved");
    const replay = await post({ action: "apply_restore", archive_id: archive.archive_id, preview_id: preview.preview_id });
    expect(replay.status).toBe(409);
  });

  it("inserts restored active event triggers disabled and records the safety action before owner reactivation", async () => {
    const storage = createDOStorage(), secret = "space-data-ops-test-secret-long-enough", r2 = mockR2();
    const space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret, SCRIPTS_R2: r2 as never,
      AGENTS_WORKER: { async fetch() { return Response.json({ present: false }); } } as unknown as Fetcher } as never);
    const token = await mintInternalToken(secret, "tenant-a");
    const headers = { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token };
    const post = (body: Record<string, unknown>) => space.fetch(new Request("https://space/data-ops", { method: "POST", headers, body: JSON.stringify({ tenant_id: "tenant-a", space_id: "space-a", actor_id: "owner-a", ...body }) }));
    await space.fetch(new Request("https://space/data-ops?tenant_id=tenant-a&space_id=space-a", { headers }));
    storage.sql.exec("INSERT INTO projects(id,space_id,name) VALUES(?,?,?)", "project-a", "space-a", "Project A");
    storage.sql.exec("INSERT INTO event_triggers(id,space_id,project_id,event_type,script_name,enabled) VALUES(?,?,?,?,?,1)", "trigger-a", "space-a", "project-a", "thread.created", "external-effect-script");

    const exported = await post({ action: "export", request_id: "trigger-archive" });
    expect(exported.status).toBe(201);
    const { archive_id: archiveId } = await exported.json() as { archive_id: string };
    storage.sql.exec("DELETE FROM event_triggers WHERE id=?", "trigger-a");

    const previewResponse = await post({ action: "preview_restore", archive_id: archiveId });
    const preview = await previewResponse.json() as { preview_id: string; safety_actions: { archived_active_event_trigger_count: number; missing_event_triggers_will_be_inserted_disabled: boolean; existing_event_trigger_state_will_be_preserved: boolean } };
    expect(previewResponse.status).toBe(200);
    expect(preview.safety_actions).toEqual({ archived_active_event_trigger_count: 1, missing_event_triggers_will_be_inserted_disabled: true, existing_event_trigger_state_will_be_preserved: true,
      archived_active_task_count: 0, would_insert_active_tasks_blocked_for_human_intervention: 0, archived_terminal_task_count: 0, existing_task_state_will_be_preserved: true,
      extension_resource_objects: { snapshot_objects: 0, snapshot_bytes: 0, will_restore: 0, will_restore_bytes: 0, restored: 0, restored_bytes: 0,
        preserved_current: 0, preserved_current_bytes: 0, skipped_stale: 0, skipped_stale_bytes: 0, skipped_quota: 0, skipped_quota_bytes: 0 } });

    const applied = await post({ action: "apply_restore", archive_id: archiveId, preview_id: preview.preview_id });
    expect(applied.status).toBe(200);
    expect(await applied.json()).toMatchObject({ safety_actions: { restored_event_triggers_inserted_disabled: 1, restored_tasks_blocked_for_human_intervention: 0 } });
    expect(storage.sql.exec<{ enabled: number }>("SELECT enabled FROM event_triggers WHERE id=?", "trigger-a").toArray()).toEqual([{ enabled: 0 }]);
    expect(JSON.parse(storage.sql.exec<{ safety_actions_json: string }>("SELECT safety_actions_json FROM space_archive_restores WHERE id=?", preview.preview_id).toArray()[0]!.safety_actions_json)).toEqual({
      restored_event_triggers_inserted_disabled: 1, restored_tasks_blocked_for_human_intervention: 0,
      extension_resource_objects: { snapshot_objects: 0, snapshot_bytes: 0, will_restore: 0, will_restore_bytes: 0, restored: 0, restored_bytes: 0,
        preserved_current: 0, preserved_current_bytes: 0, skipped_stale: 0, skipped_stale_bytes: 0, skipped_quota: 0, skipped_quota_bytes: 0 },
      knowledge: { restoredDocuments: 0, restoredChunks: 0, preservedCurrentDocuments: 0, blockedByDeletionDocuments: 0, requiresReindexDocuments: 0 },
    });
    const restoreList = await space.fetch(new Request("https://space/data-ops?tenant_id=tenant-a&space_id=space-a&actor_id=owner-a", { headers }));
    expect(await restoreList.json()).toMatchObject({ restores: [{ id: preview.preview_id, status: "completed", safety_actions: { restored_event_triggers_inserted_disabled: 1 } }] });

    storage.sql.exec("UPDATE projects SET status='archived' WHERE id=?", "project-a");
    const blockedReactivation = await space.fetch(new Request("https://space/event-triggers/trigger-a?space_id=space-a", { method: "PATCH", headers, body: JSON.stringify({ enabled: true, actor_id: "owner-a" }) }));
    expect(blockedReactivation.status).toBe(409);
    storage.sql.exec("UPDATE projects SET status='active' WHERE id=?", "project-a");
    const reactivated = await space.fetch(new Request("https://space/event-triggers/trigger-a?space_id=space-a", { method: "PATCH", headers, body: JSON.stringify({ enabled: true, actor_id: "owner-a" }) }));
    expect(reactivated.status).toBe(200);
    expect(storage.sql.exec<{ enabled: number; updated_by: string }>("SELECT enabled,updated_by FROM event_triggers WHERE id=?", "trigger-a").toArray()).toEqual([{ enabled: 1, updated_by: "owner-a" }]);
  });

  it("blocks restored active tasks for human review and never overwrites current or terminal task state", async () => {
    const storage = createDOStorage(), secret = "space-data-ops-test-secret-long-enough", r2 = mockR2();
    const space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret, SCRIPTS_R2: r2 as never } as never);
    const token = await mintInternalToken(secret, "tenant-a");
    const headers = { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token };
    const post = (body: Record<string, unknown>) => space.fetch(new Request("https://space/data-ops", { method: "POST", headers,
      body: JSON.stringify({ tenant_id: "tenant-a", space_id: "space-a", actor_id: "owner-a", ...body }) }));
    await space.fetch(new Request("https://space/data-ops?tenant_id=tenant-a&space_id=space-a", { headers }));
    const insertTask = (id: string, status: string) => storage.sql.exec(
      "INSERT INTO tasks(id,space_id,title,status,dependencies,claimed_by,lease_expires_at) VALUES(?,?,?,?,?,?,?)",
      id, "space-a", `${id} archived title`, status, "[]", status === "in_progress" ? "old-worker" : null,
      status === "in_progress" ? "2025-01-01T00:00:00.000Z" : null);
    insertTask("pending-task", "pending");
    insertTask("in-progress-task", "in_progress");
    insertTask("terminal-task", "completed");
    insertTask("current-task", "pending");

    const exported = await post({ action: "export", request_id: "task-replay-archive" });
    expect(exported.status).toBe(201);
    const { archive_id: archiveId } = await exported.json() as { archive_id: string };
    storage.sql.exec("DELETE FROM tasks WHERE id IN ('pending-task','in-progress-task','terminal-task')");
    storage.sql.exec("UPDATE tasks SET status='completed',title='current title' WHERE id='current-task'");

    const previewResponse = await post({ action: "preview_restore", archive_id: archiveId });
    expect(previewResponse.status, JSON.stringify(await previewResponse.clone().json())).toBe(200);
    const preview = await previewResponse.json() as { preview_id: string; safety_actions: {
      archived_active_task_count: number;
      would_insert_active_tasks_blocked_for_human_intervention: number;
      archived_terminal_task_count: number;
      existing_task_state_will_be_preserved: boolean;
    } };
    expect(preview.safety_actions).toEqual({ archived_active_event_trigger_count: 0,
      missing_event_triggers_will_be_inserted_disabled: true,
      existing_event_trigger_state_will_be_preserved: true,
      archived_active_task_count: 3,
      would_insert_active_tasks_blocked_for_human_intervention: 2, archived_terminal_task_count: 1,
      existing_task_state_will_be_preserved: true,
      extension_resource_objects: { snapshot_objects: 0, snapshot_bytes: 0, will_restore: 0, will_restore_bytes: 0, restored: 0, restored_bytes: 0,
        preserved_current: 0, preserved_current_bytes: 0, skipped_stale: 0, skipped_stale_bytes: 0, skipped_quota: 0, skipped_quota_bytes: 0 } });

    const applied = await post({ action: "apply_restore", archive_id: archiveId, preview_id: preview.preview_id });
    expect(applied.status, JSON.stringify(await applied.clone().json())).toBe(200);
    expect(await applied.json()).toMatchObject({ safety_actions: { restored_tasks_blocked_for_human_intervention: 2 } });
    expect(storage.sql.exec<{ id: string; status: string; intervention_status: string | null; claimed_by: string | null; lease_expires_at: string | null }>(
      "SELECT id,status,intervention_status,claimed_by,lease_expires_at FROM tasks WHERE id IN ('pending-task','in-progress-task') ORDER BY id").toArray()).toEqual([
      { id: "in-progress-task", status: "blocked", intervention_status: "REQUIRES_HUMAN_INTERVENTION", claimed_by: null, lease_expires_at: null },
      { id: "pending-task", status: "blocked", intervention_status: "REQUIRES_HUMAN_INTERVENTION", claimed_by: null, lease_expires_at: null },
    ]);
    expect(storage.sql.exec<{ id: string; status: string; title: string }>(
      "SELECT id,status,title FROM tasks WHERE id IN ('terminal-task','current-task') ORDER BY id").toArray()).toEqual([
      { id: "current-task", status: "completed", title: "current title" },
      { id: "terminal-task", status: "completed", title: "terminal-task archived title" },
    ]);
    expect(JSON.parse(storage.sql.exec<{ safety_actions_json: string }>(
      "SELECT safety_actions_json FROM space_archive_restores WHERE id=?", preview.preview_id).toArray()[0]!.safety_actions_json))
      .toMatchObject({ restored_tasks_blocked_for_human_intervention: 2 });

    for (const taskId of ["pending-task", "in-progress-task"]) {
      const claim = await space.fetch(new Request(`https://space/tasks/${taskId}/lease`, {
        method: "POST", body: JSON.stringify({ assistantId: "new-worker" }),
      }));
      expect(claim.status).toBe(409);
      expect(await claim.json()).toMatchObject({ error_code: "task_requires_human_intervention" });
    }
  });

  it("excludes owner-managed grants from new archives and skips them in legacy restores", async () => {
    const storage = createDOStorage(), secret = "space-data-ops-test-secret-long-enough", r2 = mockR2();
    const space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret, SCRIPTS_R2: r2 as never } as never);
    const token = await mintInternalToken(secret, "tenant-a");
    const post = (body: Record<string, unknown>) => space.fetch(new Request("https://space/data-ops", { method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token },
      body: JSON.stringify({ tenant_id: "tenant-a", space_id: "space-a", actor_id: "owner-a", ...body }) }));
    await space.fetch(new Request("https://space/data-ops?tenant_id=tenant-a&space_id=space-a", {
      headers: { "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token },
    }));
    storage.sql.exec(`INSERT INTO local_grants(id,space_id,user_id,grant_type,commands_json,created_at)
      VALUES(?,?,?,?,?,?)`, "local-grant-a", "space-a", "user-a", "exec", JSON.stringify(["node"]), "2026-11-14T00:00:00.000Z");
    storage.sql.exec(`INSERT INTO extension_shared_filesystem_grants(instance_id,path,access,approved_by,approved_at)
      VALUES(?,?,?,?,?)`, "extension-a", "workspace/reports", "READ", "owner-a", "2026-11-14T00:00:00.000Z");
    storage.sql.exec(`INSERT INTO extension_project_knowledge_grants(tenant_id,space_id,project_id,instance_id,publication_id,granted_by,granted_at)
      VALUES(?,?,?,?,?,?,?)`, "tenant-a", "space-a", "project-a", "extension-a", "support_docs", "owner-a", "2026-11-14T00:00:00.000Z");

    const exported = await post({ action: "export", request_id: "grant-recovery-safety" });
    expect(exported.status).toBe(201);
    const { archive_id: archiveId } = await exported.json() as { archive_id: string };
    const archiveKey = `space-archives/tenant-a/space-a/${archiveId}.enc`;
    const stored = r2.objects.get(archiveKey)!;
    const payload = await decodeSpaceArchive(stored.bytes, secret, { tenantId: "tenant-a", spaceId: "space-a", archiveId });
    const grantRows: Record<string, Array<Record<string, unknown>>> = {
      local_grants: [{ id: "local-grant-a", space_id: "space-a", project_id: null, user_id: "user-a", grant_type: "exec", directory: null, commands_json: '["node"]', created_at: "2026-11-14T00:00:00.000Z" }],
      extension_shared_filesystem_grants: [{ instance_id: "extension-a", path: "workspace/reports", access: "READ", approved_by: "owner-a", approved_at: "2026-11-14T00:00:00.000Z" }],
      extension_project_knowledge_grants: [{ tenant_id: "tenant-a", space_id: "space-a", project_id: "project-a", instance_id: "extension-a", publication_id: "support_docs", granted_by: "owner-a", granted_at: "2026-11-14T00:00:00.000Z" }],
      extension_resource_grants: [{ instance_id: "extension-a", requirement_id: "attachments", status: "approved", revision: 1 }],
      extension_resource_operation_leases: [{ lease_id: "lease-old", instance_id: "extension-a", status: "active" }],
    };
    for (const table of Object.keys(grantRows)) {
      expect(payload.tableRows).not.toHaveProperty(table);
      expect(payload.rowCounts).not.toHaveProperty(table);
    }

    const legacyPayload = structuredClone(payload);
    for (const [table, rows] of Object.entries(grantRows)) {
      legacyPayload.tableRows[table] = rows;
      legacyPayload.rowCounts[table] = rows.length;
      storage.sql.exec(`DELETE FROM "${table}"`);
    }
    const encoded = await encodeSpaceArchive(legacyPayload, secret);
    stored.bytes = encoded.bytes;
    storage.sql.exec("UPDATE space_archive_records SET checksum=? WHERE archive_id=?", await spaceArchiveChecksum(legacyPayload), archiveId);

    const previewResponse = await post({ action: "preview_restore", archive_id: archiveId });
    expect(previewResponse.status, JSON.stringify(await previewResponse.clone().json())).toBe(200);
    const preview = await previewResponse.json() as { preview_id: string; row_counts: Record<string, number>; safety_actions: { owner_managed_grant_rows_not_restored?: Record<string, number> } };
    expect(preview.row_counts).not.toHaveProperty("extension_project_knowledge_grants");
    expect(preview.safety_actions.owner_managed_grant_rows_not_restored).toEqual({
      local_grants: 1, extension_shared_filesystem_grants: 1, extension_project_knowledge_grants: 1, extension_resource_grants: 1,
    });
    expect(preview.safety_actions.ephemeral_runtime_rows_not_restored).toEqual({ extension_resource_operation_leases: 1 });

    const applied = await post({ action: "apply_restore", archive_id: archiveId, preview_id: preview.preview_id });
    expect(applied.status, JSON.stringify(await applied.clone().json())).toBe(200);
    expect(await applied.json()).toMatchObject({ safety_actions: {
      owner_managed_grant_rows_not_restored: preview.safety_actions.owner_managed_grant_rows_not_restored,
      ephemeral_runtime_rows_not_restored: { extension_resource_operation_leases: 1 },
    } });
    for (const table of Object.keys(grantRows)) expect(storage.sql.exec(`SELECT * FROM "${table}"`).toArray()).toHaveLength(0);
    expect(JSON.parse(storage.sql.exec<{ safety_actions_json: string }>("SELECT safety_actions_json FROM space_archive_restores WHERE id=?", preview.preview_id).toArray()[0]!.safety_actions_json))
      .toMatchObject({ owner_managed_grant_rows_not_restored: preview.safety_actions.owner_managed_grant_rows_not_restored });
  });

  it("keeps an uninstalled Space extension inactive when restoring an older active installation row", async () => {
    const storage = createDOStorage(), secret = "space-data-ops-test-secret-long-enough", r2 = mockR2();
    const space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret, SCRIPTS_R2: r2 as never } as never);
    const token = await mintInternalToken(secret, "tenant-a");
    const headers = { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token };
    const post = (body: Record<string, unknown>) => space.fetch(new Request("https://space/data-ops", { method: "POST", headers,
      body: JSON.stringify({ tenant_id: "tenant-a", space_id: "space-a", actor_id: "owner-a", ...body }) }));
    const runtimeWork = (action: "acquire" | "release", workId: string) => space.fetch(new Request("https://space/extension-runtime-work", { method: "POST", headers,
      body: JSON.stringify({ action, tenantId: "tenant-a", spaceId: "space-a", projectId: null, instanceId: "installation-a", workId, workKind: "channel" }) }));
    await space.fetch(new Request("https://space/data-ops?tenant_id=tenant-a&space_id=space-a", { headers }));
    const extensionId = "ext_archive_restore";
    const manifest = JSON.stringify({ id: extensionId, name: "Archive recovery fixture" });
    storage.sql.exec("INSERT INTO installed_extensions(extension_id,manifest_json,installed_by,installed_at,updated_at) VALUES(?,?,?,?,?)",
      extensionId, manifest, "owner-a", "2026-11-14T00:00:00.000Z", "2026-11-14T00:00:00.000Z");
    storage.sql.exec(`INSERT INTO extension_instances(instance_id,extension_id,tenant_id,space_id,project_id,user_id,scope,instance_key,owner_key,installed_by,status,installed_at,removed_at,release_version)
      VALUES(?,?,?,?,?,?,?,?,?,?,'active',?,NULL,NULL)`, "installation-a", extensionId, "tenant-a", "space-a", null, null, "SPACE_SHARED", "default", "space:space-a", "owner-a", "2026-11-14T00:00:00.000Z");
    const initialAdmission = await runtimeWork("acquire", "before-archive");
    expect(initialAdmission.status).toBe(200);
    expect((await runtimeWork("release", "before-archive")).status).toBe(200);

    const exported = await post({ action: "export", request_id: "active-extension-before-uninstall" });
    expect(exported.status).toBe(201);
    const { archive_id: archiveId } = await exported.json() as { archive_id: string };
    const uninstalled = await space.fetch(new Request(`https://space/extensions/${extensionId}`, { method: "DELETE", headers }));
    expect(uninstalled.status).toBe(200);
    expect(storage.sql.exec<{ status: string }>("SELECT status FROM extension_instances WHERE instance_id='installation-a'").toArray()).toEqual([{ status: "removed" }]);

    const previewResponse = await post({ action: "preview_restore", archive_id: archiveId });
    expect(previewResponse.status, JSON.stringify(await previewResponse.clone().json())).toBe(200);
    const { preview_id: previewId } = await previewResponse.json() as { preview_id: string };
    const restored = await post({ action: "apply_restore", archive_id: archiveId, preview_id: previewId });
    expect(restored.status, JSON.stringify(await restored.clone().json())).toBe(200);
    expect(storage.sql.exec<{ status: string }>("SELECT status FROM extension_instances WHERE instance_id='installation-a'").toArray()).toEqual([{ status: "removed" }]);
    const admissionAfterRestore = await runtimeWork("acquire", "after-restore");
    expect(admissionAfterRestore.status).toBe(409);
    expect(await admissionAfterRestore.json()).toMatchObject({ error_code: "extension_installation_inactive", acquired: false });
  });

  it("previews exact merge inserts and skips without mutating current rows, then persists the applied outcome", async () => {
    const storage = createDOStorage(), secret = "space-data-ops-test-secret-long-enough", r2 = mockR2();
    const space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret, SCRIPTS_R2: r2 as never,
      AGENTS_WORKER: { async fetch() { return Response.json({ present: false }); } } as unknown as Fetcher } as never);
    const token = await mintInternalToken(secret, "tenant-a");
    const post = (body: Record<string, unknown>) => space.fetch(new Request("https://space/data-ops", { method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token },
      body: JSON.stringify({ tenant_id: "tenant-a", space_id: "space-a", actor_id: "owner-a", ...body }) }));
    await space.fetch(new Request("https://space/data-ops?tenant_id=tenant-a&space_id=space-a", { headers: { "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token } }));
    storage.sql.exec("INSERT INTO projects(id,space_id,name,status) VALUES(?,?,?,?)", "project-existing", "space-a", "Archived name", "active");
    storage.sql.exec("INSERT INTO projects(id,space_id,name,status) VALUES(?,?,?,?)", "project-missing", "space-a", "To restore", "active");
    const exported = await post({ action: "export", request_id: "merge-preview-receipt" });
    expect(exported.status).toBe(201);
    const archive = await exported.json() as { archive_id: string };
    storage.sql.exec("UPDATE projects SET name='Current name' WHERE id='project-existing'");
    storage.sql.exec("DELETE FROM projects WHERE id='project-missing'");

    const previewResponse = await post({ action: "preview_restore", archive_id: archive.archive_id });
    expect(previewResponse.status).toBe(200);
    const preview = await previewResponse.json() as { preview_id: string; row_merge: { would_insert: Record<string, number>; would_skip_by_constraints: Record<string, number> } };
    expect(preview.row_merge.would_insert.projects).toBe(1);
    expect(preview.row_merge.would_skip_by_constraints.projects).toBe(1);
    expect(storage.sql.exec("SELECT id,name FROM projects WHERE id IN ('project-existing','project-missing') ORDER BY id").toArray()).toEqual([
      { id: "project-existing", name: "Current name" },
    ]);

    const applied = await post({ action: "apply_restore", archive_id: archive.archive_id, preview_id: preview.preview_id });
    expect(applied.status).toBe(200);
    expect(await applied.json()).toMatchObject({ restored_counts: { projects: 1 }, skipped_counts: { projects: 1 } });
    expect(storage.sql.exec("SELECT id,name FROM projects WHERE id IN ('project-existing','project-missing') ORDER BY id").toArray()).toEqual([
      { id: "project-existing", name: "Current name" }, { id: "project-missing", name: "To restore" },
    ]);
    expect(storage.sql.exec<{ skipped_counts_json: string }>("SELECT skipped_counts_json FROM space_archive_restores WHERE id=?", preview.preview_id).toArray())
      .toEqual([{ skipped_counts_json: expect.any(String) }]);
    expect(JSON.parse(storage.sql.exec<{ skipped_counts_json: string }>("SELECT skipped_counts_json FROM space_archive_restores WHERE id=?", preview.preview_id).toArray()[0]!.skipped_counts_json))
      .toMatchObject({ projects: 1 });
    const listed = await space.fetch(new Request("https://space/data-ops?tenant_id=tenant-a&space_id=space-a", {
      headers: { "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token },
    }));
    expect(await listed.json()).toMatchObject({ restores: [{ id: preview.preview_id, skipped_counts: { projects: 1 } }] });
  });

  it("captures bounded workspace bytes and retries a checksum-verified missing-object restore without overwriting conflicts", async () => {
    const storage = createDOStorage(), secret = "space-data-ops-test-secret-long-enough", r2 = mockR2();
    const space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret, SCRIPTS_R2: r2 as never } as never);
    const token = await mintInternalToken(secret, "tenant-a");
    const post = (body: Record<string, unknown>) => space.fetch(new Request("https://space/data-ops", { method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token }, body: JSON.stringify({ tenant_id: "tenant-a", space_id: "space-a", actor_id: "owner-a", ...body }) }));
    await space.fetch(new Request("https://space/data-ops?tenant_id=tenant-a&space_id=space-a", { headers: { "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token } }));
    const key = "spaces/space-a/projects/project-a/assets/readme-a.txt", secondKey = "spaces/space-a/projects/project-a/assets/readme-b.txt";
    const extensionArtifactKey = "spaces/space-a/extensions/ext_example/1.0.0/dashboard.html";
    const agentConfigKeys = ["agents.md", "scripts.json", "skills.json", "system-prompt.md"].map(name => `spaces/space-a/agents/agent-a/${name}`);
    const assistantWorkspaceKey = "spaces/space-a/workspace/reports/summary.md";
    const learnedSkillKeys = ["code.ts", "SCRIPT.md"].map(name => `spaces/space-a/scripts/research/${name}`);
    const otherSpaceKey = "spaces/space-b/projects/project-b/assets/private.txt";
    const original = new TextEncoder().encode("canonical workspace object contents"), secondOriginal = new TextEncoder().encode("second canonical workspace object");
    const extensionArtifact = new TextEncoder().encode("<main>signed package dashboard artifact</main>");
    const agentConfigOriginals = agentConfigKeys.map((_, index) => new TextEncoder().encode(`agent configuration ${index + 1}`));
    const assistantWorkspaceOriginal = new TextEncoder().encode("Space Assistant report");
    const learnedSkillOriginals = learnedSkillKeys.map((_, index) => new TextEncoder().encode(`learned skill source ${index + 1}`));
    await r2.put(key, original, { httpMetadata: { contentType: "text/plain", cacheControl: "private, max-age=60", cacheExpiry: new Date("2027-01-02T03:04:05.000Z") }, customMetadata: { uploadedBy: "owner-a" } });
    await r2.put(secondKey, secondOriginal);
    await r2.put(extensionArtifactKey, extensionArtifact, { httpMetadata: { contentType: "text/html; charset=utf-8" }, customMetadata: { releaseVersion: "1.0.0" } });
    for (const [index, agentConfigKey] of agentConfigKeys.entries()) await r2.put(agentConfigKey, agentConfigOriginals[index]!);
    await r2.put(assistantWorkspaceKey, assistantWorkspaceOriginal);
    for (const [index, learnedSkillKey] of learnedSkillKeys.entries()) await r2.put(learnedSkillKey, learnedSkillOriginals[index]!);
    await r2.put(otherSpaceKey, new TextEncoder().encode("must stay outside the archive"));

    const exported = await post({ action: "export", request_id: "workspace-object-archive-1" });
    expect(exported.status).toBe(201);
    const { archive_id: archiveId } = await exported.json() as { archive_id: string };
    const archiveKey = `space-archives/tenant-a/space-a/${archiveId}.enc`;
    const archivedPayload = await decodeSpaceArchive(r2.objects.get(archiveKey)!.bytes, secret, { tenantId: "tenant-a", spaceId: "space-a", archiveId });
    expect(archivedPayload.objectReferences.map(ref => ref.key)).toEqual([key, secondKey, extensionArtifactKey, ...agentConfigKeys, assistantWorkspaceKey, ...learnedSkillKeys]);
    expect(archivedPayload.objectSnapshots).toHaveLength(10);
    await r2.delete(key);
    await r2.delete(secondKey);
    await r2.delete(extensionArtifactKey);
    for (const agentConfigKey of agentConfigKeys) await r2.delete(agentConfigKey);
    await r2.delete(assistantWorkspaceKey);
    for (const learnedSkillKey of learnedSkillKeys) await r2.delete(learnedSkillKey);

    const previewResponse = await post({ action: "preview_restore", archive_id: archiveId });
    expect(previewResponse.status).toBe(200);
    const preview = await previewResponse.json() as { preview_id: string; object_restore_required_count: number };
    expect(preview.object_restore_required_count).toBe(10);

    await r2.put(key, new TextEncoder().encode("concurrent replacement must not be overwritten"));
    const conflicted = await post({ action: "apply_restore", archive_id: archiveId, preview_id: preview.preview_id });
    expect(conflicted.status).toBe(409);
    expect(new TextDecoder().decode(new Uint8Array(await (await r2.get(key))!.arrayBuffer()))).toBe("concurrent replacement must not be overwritten");

    await r2.delete(key);
    r2.failNextWriteForKey(secondKey);
    const interrupted = await post({ action: "apply_restore", archive_id: archiveId, preview_id: preview.preview_id });
    expect(interrupted.status).toBe(503);
    expect(storage.sql.exec<{ status: string; restored_object_count: number }>("SELECT status,restored_object_count FROM space_archive_restores WHERE id=?", preview.preview_id).toArray()[0]).toEqual({ status: "partial", restored_object_count: 1 });
    expect(new Uint8Array(await (await r2.get(key))!.arrayBuffer())).toEqual(original);
    expect(await r2.get(secondKey)).toBeUndefined();

    const restored = await post({ action: "apply_restore", archive_id: archiveId, preview_id: preview.preview_id });
    expect(restored.status).toBe(200);
    expect(await restored.json()).toMatchObject({ restored_object_count: 10 });
    expect(new Uint8Array(await (await r2.get(key))!.arrayBuffer())).toEqual(original);
    expect(new Uint8Array(await (await r2.get(secondKey))!.arrayBuffer())).toEqual(secondOriginal);
    expect(new Uint8Array(await (await r2.get(extensionArtifactKey))!.arrayBuffer())).toEqual(extensionArtifact);
    for (const [index, agentConfigKey] of agentConfigKeys.entries()) {
      expect(new Uint8Array(await (await r2.get(agentConfigKey))!.arrayBuffer())).toEqual(agentConfigOriginals[index]);
    }
    expect(new Uint8Array(await (await r2.get(assistantWorkspaceKey))!.arrayBuffer())).toEqual(assistantWorkspaceOriginal);
    for (const [index, learnedSkillKey] of learnedSkillKeys.entries()) {
      expect(new Uint8Array(await (await r2.get(learnedSkillKey))!.arrayBuffer())).toEqual(learnedSkillOriginals[index]);
    }
    expect(r2.objects.get(extensionArtifactKey)).toMatchObject({ httpMetadata: { contentType: "text/html; charset=utf-8" }, customMetadata: { releaseVersion: "1.0.0" } });
    expect(r2.objects.get(key)).toMatchObject({ httpMetadata: { contentType: "text/plain", cacheControl: "private, max-age=60", cacheExpiry: new Date("2027-01-02T03:04:05.000Z") }, customMetadata: { uploadedBy: "owner-a" } });
    expect(r2.objects.has(otherSpaceKey)).toBe(true);
    expect(storage.sql.exec<{ status: string; restored_object_count: number }>("SELECT status,restored_object_count FROM space_archive_restores WHERE id=?", preview.preview_id).toArray()[0]).toEqual({ status: "completed", restored_object_count: 10 });
  });

  it("archives project coordinator heads and restores them through an authenticated retryable bridge", async () => {
    const storage = createDOStorage(), secret = "space-data-ops-test-secret-long-enough", r2 = mockR2();
    const workspaceScope = { tenantId: "tenant-a", spaceId: "space-a", projectId: "project-a", jurisdiction: "global" as const };
    let coordinator = workspaceCoordinator(new WorkspaceStorage(), r2, secret);
    const projectSettingsSnapshot = { version: 1 as const, scope: { tenantId: "tenant-a", spaceId: "space-a", projectId: "project-a" },
      mainRuntimeProfile: { profile: "standard-2" as const, sourceVersion: 4, sourceUpdatedBy: "source-owner", sourceUpdatedAt: "2026-11-14T10:00:00.000Z" },
      restartRecipes: { recipes: [{ id: "web", label: "Web", workingDirectory: "apps/web", argv: ["npm", "run", "start"], manualVerification: "Check /health manually." }],
        sourceVersion: 2, sourceUpdatedBy: "source-owner", sourceUpdatedAt: "2026-11-14T10:00:00.000Z" } };
    let projectProfileRestored = false, projectRecipesRestored = false;
    const coordinatorCall = async (target: WorkspaceCoordinatorDO, path: string, body: unknown) => target.fetch(new Request(`https://workspace${path}`, {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a",
        "x-naelao-internal-token": await mintInternalToken(secret, "tenant-a") }, body: JSON.stringify(body),
    }));
    const agentsWorker = { async fetch(request: Request) {
      const body = await request.json() as Record<string, unknown>;
      const path = new URL(request.url).pathname;
      if (path.endsWith("/archive/project-settings/export")) return Response.json({ present: true, snapshot: projectSettingsSnapshot });
      if (path.endsWith("/archive/project-settings/restore")) {
        if (body.mode === "preview") return Response.json({ preview: {
          mainRuntimeProfile: projectProfileRestored ? "preserved_current" : "will_restore",
          restartRecipes: projectRecipesRestored ? "preserved_current" : "will_restore",
        } });
        const restored = { mainRuntimeProfile: projectProfileRestored ? "preserved_current" : "restored",
          restartRecipes: projectRecipesRestored ? "preserved_current" : "restored" };
        projectProfileRestored = true; projectRecipesRestored = true;
        return Response.json({ restored });
      }
      if (path.endsWith("/archive/export")) {
        const response = await coordinatorCall(coordinator, "/v1/archive/export", { scope: body.scope });
        if (!response.ok) return response;
        const result = await response.json() as { present: boolean; snapshot?: { policyGeneration: number; branches: Array<{ head: Record<string, unknown>; base: unknown }> }; objectReferences?: unknown[] };
        if (!result.present || !result.snapshot) return Response.json({ present: false });
        const branches = result.snapshot.branches.map(item => {
          const { scope: _scope, ...head } = item.head;
          return { head, base: item.base };
        });
        return Response.json({ present: true, snapshot: { version: 1, projectId: workspaceScope.projectId,
          jurisdiction: workspaceScope.jurisdiction, policyGeneration: result.snapshot.policyGeneration, branches }, objectReferences: result.objectReferences });
      }
      if (path.endsWith("/archive/restore")) {
        const snapshot = body.snapshot as { policyGeneration: number; branches: Array<{ head: Record<string, unknown>; base: unknown }> };
        const restoredSnapshot = { version: 1, scope: { tenantId: "tenant-a", spaceId: body.spaceId, projectId: body.projectId, jurisdiction: body.jurisdiction },
          policyGeneration: snapshot.policyGeneration, branches: snapshot.branches.map(item => ({ head: { ...item.head, version: 1, scope: {
            tenantId: "tenant-a", spaceId: body.spaceId, projectId: body.projectId, jurisdiction: body.jurisdiction,
          } }, base: item.base })) };
        return coordinatorCall(coordinator, "/v1/archive/restore", { snapshot: restoredSnapshot, restoreId: body.restoreId });
      }
      return Response.json({ error_code: "not_found" }, { status: 404 });
    } } as unknown as Fetcher;
    const space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret, SCRIPTS_R2: r2 as never, AGENTS_WORKER: agentsWorker } as never);
    const token = await mintInternalToken(secret, "tenant-a");
    const headers = { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token };
    const post = (body: Record<string, unknown>) => space.fetch(new Request("https://space/data-ops", { method: "POST", headers,
      body: JSON.stringify({ tenant_id: "tenant-a", space_id: "space-a", actor_id: "owner-a", ...body }) }));
    await space.fetch(new Request("https://space/data-ops?tenant_id=tenant-a&space_id=space-a", { headers }));
    storage.sql.exec("INSERT INTO projects(id,space_id,name) VALUES(?,?,?)", "project-a", "space-a", "Project A");

    const committed = new TextEncoder().encode("committed canonical project workspace");
    const hash = await crypto.subtle.digest("SHA-256", committed).then(digest => [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, "0")).join(""));
    const contentKey = `workspace-v1/tenant-a/space-a/project-a/global/content/${hash}`;
    await r2.put(contentKey, committed);
    expect((await coordinatorCall(coordinator, "/v1/initialize", { scope: workspaceScope, branch: "main", entries: [
      { path: "src/main.ts", sha256: hash, size: committed.byteLength, executable: false, objectKey: contentKey },
    ] })).status).toBe(200);
    expect((await coordinatorCall(coordinator, "/v1/branch", { scope: workspaceScope, sourceBranch: "main", branch: "runs/agent-a" })).status).toBe(200);

    const coordinatorExport = await coordinatorCall(coordinator, "/v1/archive/export", { scope: workspaceScope });
    expect(coordinatorExport.status, JSON.stringify(await coordinatorExport.clone().json())).toBe(200);
    const exported = await post({ action: "export", request_id: "project-workspace-archive" });
    expect(exported.status, JSON.stringify(await exported.clone().json())).toBe(201);
    const { archive_id: archiveId } = await exported.json() as { archive_id: string };
    const archiveKey = `space-archives/tenant-a/space-a/${archiveId}.enc`;
    const archived = await decodeSpaceArchive(r2.objects.get(archiveKey)!.bytes, secret, { tenantId: "tenant-a", spaceId: "space-a", archiveId });
    expect(archived.projectRuntimeSettingsVersion).toBe(1);
    expect(archived.projectRuntimeSettings).toEqual([projectSettingsSnapshot]);
    expect(archived.projectRuntimeSettings?.[0]).not.toHaveProperty("runtimeAllocation");
    expect(archived.workspaceSnapshots).toHaveLength(1);
    expect(archived.workspaceSnapshots?.[0]).toMatchObject({ projectId: "project-a", jurisdiction: "global", branches: [
      { head: { branch: "main", revision: 1 } }, { head: { branch: "runs/agent-a", revision: 1 }, base: { parentBranch: "main", revision: 1 } },
    ] });
    const workspaceReferences = archived.objectReferences.filter(ref => ref.key.startsWith("workspace-v1/"));
    expect(workspaceReferences.length).toBeGreaterThanOrEqual(2);
    for (const ref of workspaceReferences) await r2.delete(ref.key);

    const conflictStorage = new WorkspaceStorage();
    let different = new WorkspaceCoordinatorDO({ storage: conflictStorage } as never, { PLATFORM_SECRET: secret, SCRIPTS_R2: r2 as never } as never);
    const differentBytes = new TextEncoder().encode("concurrent current project head");
    const differentHash = await crypto.subtle.digest("SHA-256", differentBytes).then(digest => [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, "0")).join(""));
    const differentKey = `workspace-v1/tenant-a/space-a/project-a/global/content/${differentHash}`;
    await r2.put(differentKey, differentBytes);
    await coordinatorCall(different, "/v1/initialize", { scope: workspaceScope, branch: "main", entries: [
      { path: "src/current.ts", sha256: differentHash, size: differentBytes.byteLength, executable: false, objectKey: differentKey },
    ] });
    const currentHeadResponse = await different.fetch(new Request("https://workspace/v1/head?branch=main", { headers: {
      "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": await mintInternalToken(secret, "tenant-a"),
    } }));
    const currentHeadBeforeRestore = await currentHeadResponse.json();
    coordinator = different;
    const previewResponse = await post({ action: "preview_restore", archive_id: archiveId });
    expect(previewResponse.status).toBe(200);
    const preview = await previewResponse.json() as { preview_id: string; workspace_restore_count: number; object_restore_required_count: number;
      project_runtime_settings: { projects: number; will_restore: { main_runtime_profile: number; restart_recipes: number } } };
    expect(preview).toMatchObject({ workspace_restore_count: 1, object_restore_required_count: workspaceReferences.length,
      project_runtime_settings: { projects: 1, will_restore: { main_runtime_profile: 1, restart_recipes: 1 } } });
    const rejected = await post({ action: "apply_restore", archive_id: archiveId, preview_id: preview.preview_id });
    expect(rejected.status).toBe(409);
    expect(storage.sql.exec<{ status: string }>("SELECT status FROM space_archive_restores WHERE id=?", preview.preview_id).toArray()[0]?.status).toBe("partial");
    const currentHead = await different.fetch(new Request("https://workspace/v1/head?branch=main", { headers: {
      "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": await mintInternalToken(secret, "tenant-a"),
    } }));
    expect(await currentHead.json()).toEqual(currentHeadBeforeRestore);

    coordinator = workspaceCoordinator(new WorkspaceStorage(), r2, secret);
    const restored = await post({ action: "apply_restore", archive_id: archiveId, preview_id: preview.preview_id });
    expect(restored.status, JSON.stringify(await restored.clone().json())).toBe(200);
    expect(await restored.json()).toMatchObject({ restored_workspace_count: 1, safety_actions: { project_runtime_settings: {
      projects: 1, restored: { main_runtime_profile: 1, restart_recipes: 1 }, preserved_current: { main_runtime_profile: 0, restart_recipes: 0 },
    } } });
    expect(JSON.parse(storage.sql.exec<{ safety_actions_json: string }>("SELECT safety_actions_json FROM space_archive_restores WHERE id=?", preview.preview_id).toArray()[0]!.safety_actions_json))
      .toMatchObject({ project_runtime_settings: { restored: { main_runtime_profile: 1, restart_recipes: 1 } } });
    const restoredHead = await coordinator.fetch(new Request("https://workspace/v1/head?branch=runs%2Fagent-a", { headers: {
      "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": await mintInternalToken(secret, "tenant-a"),
    } }));
    expect(await restoredHead.json()).toMatchObject({ head: { revision: 1 }, branchBase: { parentBranch: "main", revision: 1 } });
    expect(storage.sql.exec<{ status: string }>("SELECT status FROM space_archive_restores WHERE id=?", preview.preview_id).toArray()[0]?.status).toBe("completed");
  });

  it("retries a failed archive write with the same request and archive identity", async () => {
    const storage = createDOStorage(), secret = "space-data-ops-test-secret-long-enough", r2 = mockR2();
    const space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret, SCRIPTS_R2: r2 as never } as never);
    const token = await mintInternalToken(secret, "tenant-a");
    const post = (body: Record<string, unknown>) => space.fetch(new Request("https://space/data-ops", { method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token }, body: JSON.stringify({ tenant_id: "tenant-a", space_id: "space-a", actor_id: "owner-a", ...body }) }));
    await space.fetch(new Request("https://space/data-ops?tenant_id=tenant-a&space_id=space-a", { headers: { "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token } }));
    r2.failNextWrite();
    const failed = await post({ action: "export", request_id: "restart-1" });
    const first = await failed.json() as { archive_id: string };
    expect(failed.status).toBe(503);
    const retried = await post({ action: "export", request_id: "restart-1" });
    const second = await retried.json() as { archive_id: string };
    expect(retried.status).toBe(201);
    expect(second.archive_id).toBe(first.archive_id);
  });

  it("resumes an interrupted v2 chunked object export and restores authenticated object bytes", async () => {
    const storage = createDOStorage(), secret = "space-data-ops-test-secret-long-enough", r2 = mockR2();
    let space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret, SCRIPTS_R2: r2 as never } as never);
    const token = await mintInternalToken(secret, "tenant-a");
    const post = (body: Record<string, unknown>) => space.fetch(new Request("https://space/data-ops", { method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token }, body: JSON.stringify({ tenant_id: "tenant-a", space_id: "space-a", actor_id: "owner-a", ...body }) }));
    await space.fetch(new Request("https://space/data-ops?tenant_id=tenant-a&space_id=space-a", { headers: { "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token } }));
    const key = "spaces/space-a/projects/project-a/workspace/large.bin";
    const original = new Uint8Array(5 * 1024 * 1024 + 19);
    for (let index = 0; index < original.length; index++) original[index] = (index * 17) % 251;
    await r2.put(key, original);
    r2.failChunkWriteAfter(1);
    const failed = await post({ action: "export", request_id: "chunked-resume-1" });
    expect(failed.status).toBe(503);
    const first = await failed.json() as { archive_id: string; error_code?: string; message?: string };
    const chunkPrefix = `space-archives/tenant-a/space-a/${first.archive_id}.chunks/`;
    expect([...r2.objects.keys()].filter(candidate => candidate.startsWith(chunkPrefix)), JSON.stringify({ response: first, keys: [...r2.objects.keys()] })).toHaveLength(1);

    space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret, SCRIPTS_R2: r2 as never } as never);
    const retried = await post({ action: "export", request_id: "chunked-resume-1" });
    expect(retried.status, JSON.stringify(await retried.clone().json())).toBe(201);
    expect(await retried.json()).toMatchObject({ archive_id: first.archive_id });
    const archiveKey = `space-archives/tenant-a/space-a/${first.archive_id}.enc`;
    const archived = await decodeSpaceArchive(r2.objects.get(archiveKey)!.bytes, secret, { tenantId: "tenant-a", spaceId: "space-a", archiveId: first.archive_id });
    expect(archived.formatVersion).toBe(2);
    expect(archived.objectSnapshots?.[0]).toMatchObject({ key, objectIndex: 0, size: original.byteLength });
    expect(JSON.stringify(archived.objectSnapshots)).not.toContain("bytesBase64");

    await r2.delete(key);
    const previewResponse = await post({ action: "preview_restore", archive_id: first.archive_id });
    expect(previewResponse.status, JSON.stringify(await previewResponse.clone().json())).toBe(200);
    const preview = await previewResponse.json() as { preview_id: string; object_restore_required_count: number };
    expect(preview.object_restore_required_count).toBe(1);
    const restored = await post({ action: "apply_restore", archive_id: first.archive_id, preview_id: preview.preview_id });
    expect(restored.status, JSON.stringify(await restored.clone().json())).toBe(200);
    expect(new Uint8Array(await (await r2.get(key))!.arrayBuffer())).toEqual(original);
  }, 30_000);

  it("resumes multipart parts after a Durable Object restart without rebuilding ciphertext", async () => {
    const storage = createDOStorage(), secret = "space-data-ops-test-secret-long-enough", r2 = mockR2();
    let space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret, SCRIPTS_R2: r2 as never } as never);
    const token = await mintInternalToken(secret, "tenant-a");
    const post = (body: Record<string, unknown>) => space.fetch(new Request("https://space/data-ops", { method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token }, body: JSON.stringify({ tenant_id: "tenant-a", space_id: "space-a", actor_id: "owner-a", ...body }) }));
    await space.fetch(new Request("https://space/data-ops?tenant_id=tenant-a&space_id=space-a", { headers: { "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token } }));
    storage.sql.exec("INSERT INTO sessions (id,space_id,tenant_id) VALUES (?,?,?)", "session-big", "space-a", "tenant-a");
    storage.sql.exec("INSERT INTO messages (id,session_id,role,content,created_at) VALUES (?,?,?,?,?)", "message-big", "session-big", "user", "x".repeat(6 * 1024 * 1024), "2020-01-01T00:00:00.000Z");
    r2.failMultipartPart(2);
    const failed = await post({ action: "export", request_id: "multipart-resume-1" });
    expect(failed.status).toBe(503);
    const first = await failed.json() as { archive_id: string };
    const parts = storage.sql.exec<{ completed_parts_json: string }>("SELECT completed_parts_json FROM space_archive_uploads WHERE archive_id=?", first.archive_id).toArray()[0]?.completed_parts_json;
    expect(JSON.parse(parts ?? "[]")).toHaveLength(1);
    expect(storage.sql.exec<{ bytes: Uint8Array }>("SELECT encrypted_bytes AS bytes FROM space_archive_uploads WHERE archive_id=?", first.archive_id).toArray()[0]?.bytes.byteLength).toBeGreaterThan(5 * 1024 * 1024);
    space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret, SCRIPTS_R2: r2 as never } as never);
    const retried = await post({ action: "export", request_id: "multipart-resume-1" });
    expect(retried.status).toBe(201);
    expect(await retried.json()).toMatchObject({ archive_id: first.archive_id, resumed: true });
    expect(r2.uploadedPartCount()).toBe(2);
    expect(storage.sql.exec("SELECT archive_id FROM space_archive_uploads WHERE archive_id=?", first.archive_id).toArray()).toHaveLength(0);
    expect(storage.sql.exec("SELECT archive_id FROM space_archive_records WHERE archive_id=? AND status='verified'", first.archive_id).toArray()).toHaveLength(1);
  }, 15_000);

  it("rewraps v2 object chunks before switching the archive pointer and removes old-key chunks", async () => {
    const storage = createDOStorage(), oldSecret = "space-data-ops-test-secret-long-enough", newKey = "new-archive-key-material-long-enough-2026", r2 = mockR2();
    let space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: oldSecret, SCRIPTS_R2: r2 as never } as never);
    const token = await mintInternalToken(oldSecret, "tenant-a");
    const post = (body: Record<string, unknown>) => space.fetch(new Request("https://space/data-ops", { method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token }, body: JSON.stringify({ tenant_id: "tenant-a", space_id: "space-a", actor_id: "owner-a", ...body }) }));
    await space.fetch(new Request("https://space/data-ops?tenant_id=tenant-a&space_id=space-a", { headers: { "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token } }));
    const archiveId = "archive-v2-rewrap", sourceKey = "spaces/space-a/projects/project-a/workspace/v2.bin";
    const sourceBytes = new TextEncoder().encode("immutable object content to re-encrypt");
    await r2.put(sourceKey, sourceBytes);
    const source = await r2.get(sourceKey)!;
    const ref = { key: sourceKey, etag: source.etag, size: source.size };
    const captured = await captureSpaceArchiveObjectChunked(source as never, ref, 0, { tenantId: "tenant-a", spaceId: "space-a", archiveId }, oldSecret);
    for (const chunk of captured.chunks) await r2.put(chunk.key, chunk.bytes);
    const payload = { format: "naelao-space-archive" as const, formatVersion: 2 as const, tenantId: "tenant-a", spaceId: "space-a", archiveId,
      createdAt: "2026-11-14T00:00:00.000Z", migrationVersion: 1, tableRows: {}, rowCounts: {}, objectReferences: [ref], objectSnapshots: [captured.snapshot] };
    const encoded = await encodeSpaceArchive(payload, oldSecret);
    const oldArchiveKey = `space-archives/tenant-a/space-a/${archiveId}.enc`;
    await r2.put(oldArchiveKey, encoded.bytes);
    storage.sql.exec(`INSERT INTO space_archive_records (archive_id,tenant_id,space_id,request_id,kind,status,object_key,schema_version,checksum,plaintext_bytes,row_counts_json,object_refs_json,selection_fingerprint,created_by,created_at)
      VALUES (?,?,?,?,'full','verified',?,?,?,?,?,?,NULL,?,?)`, archiveId, "tenant-a", "space-a", "rewrap-v2-route", oldArchiveKey, 1, encoded.checksum, encoded.plaintextBytes, "{}", JSON.stringify([ref]), "owner-a", "2026-11-14T00:00:00.000Z");
    const oldChunkKey = captured.chunks[0]!.key;
    expect(r2.objects.has(oldChunkKey)).toBe(true);

    space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: oldSecret, SPACE_ARCHIVE_KEY: newKey, SPACE_ARCHIVE_KEY_ID: "archive-2026-11",
      SPACE_ARCHIVE_KEY_PREVIOUS: oldSecret, SPACE_ARCHIVE_KEY_PREVIOUS_ID: "platform-secret-hkdf-v1", SCRIPTS_R2: r2 as never } as never);
    const rewrapped = await post({ action: "rewrap_archive", archive_id: archiveId });
    expect(rewrapped.status, JSON.stringify(await rewrapped.clone().json())).toBe(200);
    const outcome = await rewrapped.json() as { rewrapped: boolean };
    expect(outcome.rewrapped).toBe(true);
    const currentRecord = storage.sql.exec<{ object_key: string; checksum: string }>("SELECT object_key,checksum FROM space_archive_records WHERE archive_id=?", archiveId).toArray()[0]!;
    expect(currentRecord.object_key).not.toBe(oldArchiveKey);
    expect(currentRecord.checksum).not.toBe(encoded.checksum);
    expect(r2.objects.has(oldArchiveKey)).toBe(false);
    expect(r2.objects.has(oldChunkKey)).toBe(false);
    const activeOnly = spaceArchiveKeyringFromBindings({ platformSecret: "retired-platform-secret-material-long-enough", activeKey: newKey, activeVersion: "archive-2026-11" });
    const rotatedArchive = await decodeSpaceArchive(r2.objects.get(currentRecord.object_key)!.bytes, activeOnly, { tenantId: "tenant-a", spaceId: "space-a", archiveId });
    await expect(verifySpaceArchiveObjectSnapshots(rotatedArchive, r2 as never, activeOnly)).resolves.toBeUndefined();
  });

  it("rewraps an archive to the active key before removing the previous copy", async () => {
    const storage = createDOStorage(), secret = "space-data-ops-test-secret-long-enough", nextKey = "new-archive-key-secret-material-over-32";
    const r2 = mockR2();
    let space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret, SCRIPTS_R2: r2 as never } as never);
    const token = await mintInternalToken(secret, "tenant-a");
    const post = (body: Record<string, unknown>) => space.fetch(new Request("https://space/data-ops", { method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token }, body: JSON.stringify({ tenant_id: "tenant-a", space_id: "space-a", actor_id: "owner-a", ...body }) }));
    await space.fetch(new Request("https://space/data-ops?tenant_id=tenant-a&space_id=space-a", { headers: { "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token } }));
    const exported = await post({ action: "export", request_id: "rewrap-archive-1" });
    const archive = await exported.json() as { archive_id: string };
    const recordBefore = storage.sql.exec<{ object_key: string }>("SELECT object_key FROM space_archive_records WHERE archive_id=?", archive.archive_id).toArray()[0]!;
    space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret, SPACE_ARCHIVE_KEY: nextKey, SPACE_ARCHIVE_KEY_ID: "archive-2026-10", SPACE_ARCHIVE_KEY_PREVIOUS: secret, SPACE_ARCHIVE_KEY_PREVIOUS_ID: "archive-2026-04", SCRIPTS_R2: r2 as never } as never);
    const result = await post({ action: "rewrap_archive", archive_id: archive.archive_id });
    expect(result.status, JSON.stringify(await result.clone().json())).toBe(200);
    const recordAfter = storage.sql.exec<{ object_key: string }>("SELECT object_key FROM space_archive_records WHERE archive_id=?", archive.archive_id).toArray()[0]!;
    expect(recordAfter.object_key).not.toBe(recordBefore.object_key);
    expect(r2.objects.has(recordBefore.object_key)).toBe(false);
    const stored = r2.objects.get(recordAfter.object_key)!;
    expect(spaceArchiveKeyVersion(stored.bytes)).toBe("archive-2026-10");
    const activeOnly = spaceArchiveKeyringFromBindings({ platformSecret: secret, activeKey: nextKey, activeVersion: "archive-2026-10" });
    await expect(decodeSpaceArchive(stored.bytes, activeOnly, { tenantId: "tenant-a", spaceId: "space-a", archiveId: archive.archive_id })).resolves.toMatchObject({ archiveId: archive.archive_id });
  });

  it("resumes a bounded bulk rewrap job after a Durable Object restart", async () => {
    const storage = createDOStorage(), secret = "space-data-ops-test-secret-long-enough", nextKey = "rotated-archive-key-material-with-more-than-32-chars";
    const r2 = mockR2();
    let space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret, SCRIPTS_R2: r2 as never } as never);
    const token = await mintInternalToken(secret, "tenant-a");
    const post = (body: Record<string, unknown>) => space.fetch(new Request("https://space/data-ops", { method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token }, body: JSON.stringify({ tenant_id: "tenant-a", space_id: "space-a", actor_id: "owner-a", ...body }) }));
    await space.fetch(new Request("https://space/data-ops?tenant_id=tenant-a&space_id=space-a", { headers: { "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token } }));
    const originalKeys: string[] = [];
    for (let index = 0; index < 5; index++) {
      const response = await post({ action: "export", request_id: `bulk-rewrap-${index}` });
      expect(response.status).toBe(201);
      const archive = await response.json() as { archive_id: string };
      originalKeys.push(storage.sql.exec<{ object_key: string }>("SELECT object_key FROM space_archive_records WHERE archive_id=?", archive.archive_id).toArray()[0]!.object_key);
    }
    space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret, SPACE_ARCHIVE_KEY: nextKey, SPACE_ARCHIVE_KEY_ID: "archive-2026-10", SPACE_ARCHIVE_KEY_PREVIOUS: secret, SPACE_ARCHIVE_KEY_PREVIOUS_ID: "archive-2026-04", SCRIPTS_R2: r2 as never } as never);
    let result = await post({ action: "start_rewrap_archives" });
    const started = await result.json() as { job_id: string; status: string };
    expect(started.status).toBe("active");
    r2.failNextWrite();
    result = await post({ action: "resume_rewrap_archives", job_id: started.job_id });
    expect(result.status).toBe(503);
    expect(await post({ action: "get_rewrap_archives", job_id: started.job_id }).then(response => response.json())).toMatchObject({ status: "blocked", scanned_count: 0 });
    result = await post({ action: "resume_rewrap_archives", job_id: started.job_id });
    expect(await result.json()).toMatchObject({ status: "active", scanned_count: 3, rewrapped_count: 3 });
    space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret, SPACE_ARCHIVE_KEY: nextKey, SPACE_ARCHIVE_KEY_ID: "archive-2026-10", SPACE_ARCHIVE_KEY_PREVIOUS: secret, SPACE_ARCHIVE_KEY_PREVIOUS_ID: "archive-2026-04", SCRIPTS_R2: r2 as never } as never);
    result = await post({ action: "resume_rewrap_archives", job_id: started.job_id });
    expect(await result.json()).toMatchObject({ status: "completed", scanned_count: 5, rewrapped_count: 5 });
    expect(storage.sql.exec<{ status: string }>("SELECT status FROM space_archive_rewrap_jobs WHERE job_id=?", started.job_id).toArray()[0]?.status).toBe("completed");
    for (const key of originalKeys) expect(r2.objects.has(key)).toBe(false);
    const currentKeys = storage.sql.exec<{ object_key: string }>("SELECT object_key FROM space_archive_records WHERE tenant_id='tenant-a' AND space_id='space-a'").toArray();
    for (const item of currentKeys) expect(spaceArchiveKeyVersion(r2.objects.get(item.object_key)!.bytes)).toBe("archive-2026-10");
  });

  it("rolls back all restore writes when deferred foreign keys fail at commit", async () => {
    const storage = createDOStorage(), secret = "space-data-ops-test-secret-long-enough", r2 = mockR2();
    const space = newArchiveSpace({ storage } as never, { PLATFORM_SECRET: secret, SCRIPTS_R2: r2 as never } as never);
    const token = await mintInternalToken(secret, "tenant-a");
    const post = (body: Record<string, unknown>) => space.fetch(new Request("https://space/data-ops", { method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token }, body: JSON.stringify({ tenant_id: "tenant-a", space_id: "space-a", actor_id: "owner-a", ...body }) }));
    await space.fetch(new Request("https://space/data-ops?tenant_id=tenant-a&space_id=space-a", { headers: { "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token } }));
    storage.sql.exec("INSERT INTO sessions (id,space_id,tenant_id) VALUES (?,?,?)", "session-rollback", "space-a", "tenant-a");
    storage.sql.exec("INSERT INTO messages (id,session_id,role,content,created_at) VALUES (?,?,?,?,?)", "message-rollback", "session-rollback", "user", "must roll back", "2020-01-01T00:00:00.000Z");
    const exported = await post({ action: "export", request_id: "invalid-fk-archive" });
    const { archive_id: archiveId } = await exported.json() as { archive_id: string };
    const key = `space-archives/tenant-a/space-a/${archiveId}.enc`, stored = r2.objects.get(key)!;
    const payload = await decodeSpaceArchive(stored.bytes, secret, { tenantId: "tenant-a", spaceId: "space-a", archiveId });
    payload.tableRows.sessions = [];
    payload.rowCounts.sessions = 0;
    const encoded = await encodeSpaceArchive(payload, secret);
    stored.bytes = encoded.bytes;
    storage.sql.exec("UPDATE space_archive_records SET checksum=? WHERE archive_id=?", await spaceArchiveChecksum(payload), archiveId);
    storage.sql.exec("DELETE FROM messages WHERE id='message-rollback'");
    storage.sql.exec("DELETE FROM sessions WHERE id='session-rollback'");
    const preview = await post({ action: "preview_restore", archive_id: archiveId });
    const { preview_id: previewId } = await preview.json() as { preview_id: string };
    const applied = await post({ action: "apply_restore", archive_id: archiveId, preview_id: previewId });
    expect(applied.status).toBe(409);
    expect(storage.sql.exec("SELECT id FROM messages WHERE id='message-rollback'").toArray()).toHaveLength(0);
    expect(storage.sql.exec("SELECT id FROM sessions WHERE id='session-rollback'").toArray()).toHaveLength(0);
    expect(storage.sql.exec<{ status: string }>("SELECT status FROM space_archive_restores WHERE archive_id=?", archiveId).toArray()[0]?.status).toBe("partial");
  });
});
