import { readBoundedRequestText, verifyInternalRequest } from "@naelao/http";
import { inferWorkspaceContentType } from "@naelao/types";
import { readBytesWithHash } from "../script-engine/r2-cas.js";
import { workspaceCoordinatorRequest, type WorkspaceCoordinatorBindings } from "../workspace/workspace-client.js";
import { restoreWorkspaceErasureTombstone } from "../workspace/phase6-erasure.js";
import { validateWorkspaceContentType, type WorkspaceEntry, type WorkspaceHead, type WorkspaceScope } from "../workspace/workspace-contract.js";
import type { Env as AgentsEnv } from "../env.js";
import type { WorkspaceCoordinatorDO } from "../workspace/WorkspaceCoordinatorDO.js";
import { traced } from "@naelao/tracing";

// Stay below the Workers per-invocation R2 subrequest budget (head/get + staged put per file).
const MAX_FILES = 200;
const MAX_PUBLICATION_CHANGES = 100;
// ConcurrencyDO accepts at most 1 MiB of base64 payload per CAS mutation.
const MAX_FILE_BYTES = 20 * 1024 * 1024;
// A single 20 MiB file is sent as base64 in the checked coordinator handoff.
const MAX_STAGE_REQUEST_BYTES = 28 * 1024 * 1024;
const MAX_PUBLICATION_REQUEST_BYTES = 30 * 1024 * 1024;
const MAX_CONTROL_REQUEST_BYTES = 1024 * 1024;
const MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024;
const SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000;
const HASH = /^[a-f0-9]{64}$/;

type BridgeEnv = Pick<AgentsEnv, "PLATFORM_DB" | "PLATFORM_SECRET" | "UNIFIED_WORKSPACE_ENABLED" | "DATA_JURISDICTION" | "SCRIPTS_R2"> & {
  WORKSPACE_COORDINATOR?: DurableObjectNamespace<WorkspaceCoordinatorDO> | undefined;
  CONCURRENCY_DO?: DurableObjectNamespace;
};
const coordinatorRequest = (env: BridgeEnv, scope: WorkspaceScope, path: string, options: { method?: "GET" | "POST"; body?: unknown; bytes?: Uint8Array }) =>
  workspaceCoordinatorRequest(env as unknown as WorkspaceCoordinatorBindings, scope, path, options);
interface FilesystemRow {
  id: string;
  tenant_id: string;
  owner_id: string;
  space_id: string | null;
  project_id: string | null;
  branch: string;
  mode: string;
  consistency: string;
  status: string;
}
interface Change { path: string; expectedHash: string | null; blobId: string | null; executable?: boolean; }

const response = (body: unknown, status = 200) => Response.json(body, {
  status,
  headers: { "cache-control": "no-store" },
});
const fail = (error_code: string, status: number) => response({ error_code }, status);
async function parseJson<T>(request: Request | Response, fallback: T, maxBytes = MAX_CONTROL_REQUEST_BYTES): Promise<T> {
  try {
    const text = request instanceof Request ? await readBoundedRequestText(request, maxBytes) : await request.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) return fallback;
    return JSON.parse(text) as T;
  } catch { return fallback; }
}
const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
const sha256 = async (bytes: Uint8Array) => hex(await crypto.subtle.digest("SHA-256", bytes));
const portablePath = (path: unknown): path is string => typeof path === "string" && path.length > 0 && path.length <= 1024 &&
  !path.startsWith("/") && !path.includes("\\") && !path.includes("\0") &&
  path.split("/").every((part) => part && part !== "." && part !== ".." && new TextEncoder().encode(part).length <= 255) &&
  !path.split("/").some((part) => [".avos", ".naelao", ".git", "node_modules", ".cache", ".turbo", ".next", ".vite", "coverage", "tmp", ".tmp"].includes(part) || part === ".env" || (part.startsWith(".env.") && part !== ".env.example"));
const b64 = (bytes: Uint8Array) => {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(binary);
};
const unb64 = (value: string) => Uint8Array.from(atob(value), (character) => character.charCodeAt(0));

function workspacePrefix(row: FilesystemRow): string {
  if (!row.space_id || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(row.space_id)) throw new Error("filesystem_scope_invalid");
  if (row.project_id && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(row.project_id)) throw new Error("filesystem_scope_invalid");
  if (row.branch !== "main" && (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(row.branch) || row.branch.includes(".."))) throw new Error("filesystem_scope_invalid");
  const base = row.project_id ? `spaces/${row.space_id}/projects/${row.project_id}/workspace/` : `spaces/${row.space_id}/workspace/`;
  return `${base}branches/${row.branch}/`;
}

async function authorize(request: Request, env: BridgeEnv): Promise<{ tenantId: string; userId: string } | Response> {
  const tenantId = request.headers.get("x-naelao-tenant-id") ?? "";
  const userId = request.headers.get("x-naelao-user-id") ?? "";
  if (!tenantId || !userId || !await verifyInternalRequest(request, tenantId, env.PLATFORM_SECRET)) return fail("forbidden", 403);
  return { tenantId, userId };
}

async function filesystem(env: BridgeEnv, filesystemId: unknown, tenantId: string, ownerId: string): Promise<FilesystemRow | null> {
  if (typeof filesystemId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(filesystemId)) return null;
  const row = await env.PLATFORM_DB.prepare(`SELECT f.id,f.tenant_id,f.owner_id,f.space_id,f.project_id,f.branch,f.mode,f.consistency,f.status
    FROM sandbox_filesystems f WHERE f.id=? AND f.tenant_id=? AND f.owner_id=? AND f.status='active' AND f.mode='snapshot_diff'
      AND NOT EXISTS (SELECT 1 FROM workspace_erasure_tombstones t WHERE t.tenant_id=f.tenant_id AND t.space_id=f.space_id AND t.project_id=f.project_id)`)
    .bind(filesystemId, tenantId, ownerId).first<FilesystemRow>();
  if (!row || await workspaceErased(env, row)) return null;
  return row;
}

async function workspaceErased(env: BridgeEnv, fs: Pick<FilesystemRow, "tenant_id" | "space_id" | "project_id">): Promise<boolean> {
  if (!fs.space_id || !fs.project_id) return false;
  const row = await env.PLATFORM_DB.prepare("SELECT 1 AS erased FROM workspace_erasure_tombstones WHERE tenant_id=? AND space_id=? AND project_id=? LIMIT 1")
    .bind(fs.tenant_id, fs.space_id, fs.project_id).first<{ erased: number }>();
  if (row) return true;
  return restoreWorkspaceErasureTombstone(env.PLATFORM_DB, env.SCRIPTS_R2, {
    tenantId: fs.tenant_id, spaceId: fs.space_id, projectId: fs.project_id,
    jurisdiction: env.DATA_JURISDICTION === "eu" ? "eu" : "global",
  });
}

function conditionalBlobInsert(env: BridgeEnv, input: {
  id: string; tenantId: string; filesystemId: string; snapshotId: string; objectKey: string;
  sha256: string; size: number; executable: boolean; createdAt: string; expiresAt: string;
}) {
  return env.PLATFORM_DB.prepare(`INSERT INTO sandbox_workspace_blobs
    (id,tenant_id,filesystem_id,snapshot_id,object_key,sha256,size_bytes,executable,created_at,expires_at)
    SELECT ?,?,?,?,?,?,?,?,?,? WHERE EXISTS
      (SELECT 1 FROM sandbox_filesystems f WHERE f.id=? AND f.tenant_id=? AND f.status='active')
      AND NOT EXISTS (SELECT 1 FROM workspace_erasure_tombstones t WHERE t.tenant_id=?
        AND t.space_id=(SELECT space_id FROM sandbox_filesystems WHERE id=?)
        AND t.project_id=(SELECT project_id FROM sandbox_filesystems WHERE id=?))`)
    .bind(input.id, input.tenantId, input.filesystemId, input.snapshotId, input.objectKey, input.sha256, input.size,
      input.executable ? 1 : 0, input.createdAt, input.expiresAt,
      input.filesystemId, input.tenantId, input.tenantId, input.filesystemId, input.filesystemId);
}

async function snapshot(request: Request, env: BridgeEnv, actor: { tenantId: string; userId: string }): Promise<Response> {
  if (!env.SCRIPTS_R2) return fail("workspace_storage_unavailable", 503);
  const input = await parseJson(request, {} as { filesystemId?: unknown; computerId?: unknown });
  const fs = await filesystem(env, input.filesystemId, actor.tenantId, actor.userId);
  if (!fs) return fail("filesystem_not_found", 404);
  const unified = env.UNIFIED_WORKSPACE_ENABLED === "true" && !!fs.project_id;
  if (typeof input.computerId !== "string") return fail("computer_id_required", 400);
  const computer = await env.PLATFORM_DB.prepare("SELECT id FROM sandbox_computers WHERE id=? AND tenant_id=? AND owner_id=? AND filesystem_id=? AND deleted_at IS NULL")
    .bind(input.computerId, actor.tenantId, actor.userId, fs.id).first();
  if (!computer) return fail("computer_not_found", 404);
  const prefix = workspacePrefix(fs);
  const snapshotId = `sws_${crypto.randomUUID()}`;
  const now = new Date();
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + SNAPSHOT_TTL_MS).toISOString();
  const entries: Array<{ path: string; sha256: string; size: number; executable: boolean; blobId: string; contentType?: string }> = [];
  let coordinatorRevision: number | null = null;
  const staged: string[] = [];
  let totalBytes = 0;
  try {
    if (unified && fs.project_id && fs.space_id) {
      const scope: WorkspaceScope = { tenantId: actor.tenantId, spaceId: fs.space_id, projectId: fs.project_id, jurisdiction: env.DATA_JURISDICTION === "eu" ? "eu" : "global" };
      const manifestResponse = await coordinatorRequest(env, scope, `/v1/read?branch=${encodeURIComponent(fs.branch)}`, {});
      if (!manifestResponse.ok) return new Response(manifestResponse.body, { status: manifestResponse.status, headers: { "content-type": "application/json" } });
      const manifest = await manifestResponse.json() as { head?: WorkspaceHead; entries?: WorkspaceEntry[] };
      if (!manifest.head || !Number.isSafeInteger(manifest.head.revision) || !Array.isArray(manifest.entries) || manifest.entries.length > MAX_FILES) return fail("workspace_manifest_invalid", 503);
      coordinatorRevision = manifest.head.revision;
      const mismatches: Array<{ pathHash: string; manifestHash: string; legacyHash: string | null; mismatchClass: string }> = [];
      const manifestPaths = new Set(manifest.entries.map((entry) => entry.path));
      for (const item of manifest.entries) {
        if (!portablePath(item.path)) continue;
        if (entries.length >= MAX_FILES || item.size > MAX_FILE_BYTES || totalBytes + item.size > MAX_SNAPSHOT_BYTES) throw new Error("workspace_snapshot_limit");
        const canonical = await readBytesWithHash(env.SCRIPTS_R2, item.objectKey, MAX_FILE_BYTES);
        if (!canonical || canonical.hash !== item.sha256 || canonical.bytes.byteLength !== item.size) throw new Error("workspace_manifest_content_invalid");
        const legacy = await readBytesWithHash(env.SCRIPTS_R2, workspacePrefix(fs) + item.path, MAX_FILE_BYTES).catch(() => null);
        const mismatchClass = !legacy ? "legacy_missing"
          : legacy.hash !== item.sha256 || legacy.bytes.byteLength !== item.size ? "hash_or_size_mismatch"
          : (legacy.contentType ?? inferWorkspaceContentType(item.path)) !== (item.contentType ?? inferWorkspaceContentType(item.path)) ? "content_type_mismatch" : null;
        if (mismatchClass) {
          mismatches.push({ pathHash: await sha256(new TextEncoder().encode(item.path)), manifestHash: item.sha256, legacyHash: legacy?.hash ?? null, mismatchClass });
        }
        const blobId = `swb_${crypto.randomUUID()}`;
        const key = `sandbox-workspace-bridge/${actor.tenantId}/${fs.id}/${blobId}`;
        const contentType = item.contentType ?? inferWorkspaceContentType(item.path);
        await env.SCRIPTS_R2.put(key, canonical.bytes, { onlyIf: { etagDoesNotMatch: "*" }, customMetadata: { sha256: canonical.hash, filesystemId: fs.id, executable: String(item.executable) }, httpMetadata: { contentType } });
        staged.push(key);
        totalBytes += canonical.bytes.byteLength;
        entries.push({ path: item.path, sha256: canonical.hash, size: canonical.bytes.byteLength, executable: item.executable, blobId, contentType });
      }
      const legacyPage = await env.SCRIPTS_R2.list({ prefix: workspacePrefix(fs), limit: MAX_FILES + 1, include: ["customMetadata"] } as R2ListOptions & { include: string[] });
      if (legacyPage.objects.length > MAX_FILES || legacyPage.truncated) {
        if (staged.length) await env.SCRIPTS_R2.delete(staged).catch(() => undefined);
        return fail("workspace_dual_read_bound_exceeded", 413);
      }
      for (const object of legacyPage.objects) {
        if (object.customMetadata?.deleted === "true") continue;
        const legacyPath = object.key.slice(workspacePrefix(fs).length);
        if (!portablePath(legacyPath) || manifestPaths.has(legacyPath)) continue;
        const legacy = await readBytesWithHash(env.SCRIPTS_R2, object.key, MAX_FILE_BYTES).catch(() => null);
        mismatches.push({ pathHash: await sha256(new TextEncoder().encode(legacyPath)), manifestHash: "", legacyHash: legacy?.hash ?? null, mismatchClass: "manifest_missing" });
        if (mismatches.length >= 20) break;
      }
      if (mismatches.length) {
        console.warn("workspace_dual_read_drift", {
          client: "sandbox-workspace-bridge",
          mismatchCount: mismatches.length,
          classes: [...new Set(mismatches.map(item => item.mismatchClass))].slice(0, 4),
        });
        if (staged.length) await env.SCRIPTS_R2.delete(staged).catch(() => undefined);
        return fail("workspace_dual_read_drift", 409);
      }
    } else {
      let cursor: string | undefined;
      do {
      const page = await env.SCRIPTS_R2.list({ prefix, ...(cursor ? { cursor } : {}), limit: 1000, include: ["customMetadata"] } as R2ListOptions & { include: string[] });
      for (const object of page.objects) {
        if (object.customMetadata?.deleted === "true") continue;
        const path = object.key.slice(prefix.length);
        if (!portablePath(path)) continue;
        if (entries.length >= MAX_FILES || object.size > MAX_FILE_BYTES || totalBytes + object.size > MAX_SNAPSHOT_BYTES) throw new Error("workspace_snapshot_limit");
        const source = await readBytesWithHash(env.SCRIPTS_R2, object.key, MAX_FILE_BYTES);
        if (!source) continue;
        const blobId = `swb_${crypto.randomUUID()}`;
        const key = `sandbox-workspace-bridge/${actor.tenantId}/${fs.id}/${blobId}`;
        const executable = source.metadata.executable === "true";
        const contentType = source.contentType ?? inferWorkspaceContentType(path);
        await env.SCRIPTS_R2.put(key, source.bytes, { onlyIf: { etagDoesNotMatch: "*" }, customMetadata: { sha256: source.hash, filesystemId: fs.id, executable: String(executable) }, httpMetadata: { contentType } });
        staged.push(key);
        totalBytes += source.bytes.byteLength;
        entries.push({ path, sha256: source.hash, size: source.bytes.byteLength, executable, blobId, contentType });
      }
      cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
    }
    const snapshotInsert = fs.project_id && fs.space_id
      ? await env.PLATFORM_DB.prepare(`INSERT INTO sandbox_workspace_snapshots
        (id,tenant_id,filesystem_id,computer_id,branch,status,created_at,expires_at,coordinator_revision)
        SELECT ?,?,?,?,?, 'active',?,?,? WHERE NOT EXISTS (SELECT 1 FROM workspace_erasure_tombstones
          WHERE tenant_id=? AND space_id=? AND project_id=?)`)
        .bind(snapshotId, actor.tenantId, fs.id, input.computerId, fs.branch, createdAt, expiresAt, coordinatorRevision,
          actor.tenantId, fs.space_id, fs.project_id).run()
      : await env.PLATFORM_DB.prepare("INSERT INTO sandbox_workspace_snapshots (id,tenant_id,filesystem_id,computer_id,branch,status,created_at,expires_at,coordinator_revision) VALUES (?,?,?,?,?,'active',?,?,?)")
        .bind(snapshotId, actor.tenantId, fs.id, input.computerId, fs.branch, createdAt, expiresAt, coordinatorRevision).run();
    if (snapshotInsert.meta.changes !== 1) {
      if (staged.length) await env.SCRIPTS_R2.delete(staged).catch(() => undefined);
      return fail("workspace_erased", 410);
    }
    for (let offset = 0; offset < entries.length; offset += 50) {
      const statements: D1PreparedStatement[] = [];
      for (const entry of entries.slice(offset, offset + 50)) {
        const key = `sandbox-workspace-bridge/${actor.tenantId}/${fs.id}/${entry.blobId}`;
        statements.push(
          conditionalBlobInsert(env, { id: entry.blobId, tenantId: actor.tenantId, filesystemId: fs.id, snapshotId, objectKey: key, sha256: entry.sha256, size: entry.size, executable: entry.executable, createdAt, expiresAt }),
          env.PLATFORM_DB.prepare("INSERT INTO sandbox_workspace_snapshot_entries (snapshot_id,path,blob_id,sha256,size_bytes,executable) VALUES (?,?,?,?,?,?)").bind(snapshotId, entry.path, entry.blobId, entry.sha256, entry.size, entry.executable ? 1 : 0),
        );
      }
      await env.PLATFORM_DB.batch(statements);
    }
    if (await workspaceErased(env, fs)) {
      await env.SCRIPTS_R2.delete(staged).catch(() => undefined);
      await env.PLATFORM_DB.batch([
        env.PLATFORM_DB.prepare("DELETE FROM sandbox_workspace_snapshot_entries WHERE snapshot_id=?").bind(snapshotId),
        env.PLATFORM_DB.prepare("DELETE FROM sandbox_workspace_blobs WHERE snapshot_id=?").bind(snapshotId),
        env.PLATFORM_DB.prepare("DELETE FROM sandbox_workspace_snapshots WHERE id=?").bind(snapshotId),
      ]).catch(() => undefined);
      return fail("workspace_erased", 410);
    }
  } catch (error) {
    if (staged.length) await env.SCRIPTS_R2.delete(staged).catch(() => undefined);
    await env.PLATFORM_DB.batch([
      env.PLATFORM_DB.prepare("DELETE FROM sandbox_workspace_snapshot_entries WHERE snapshot_id=?").bind(snapshotId),
      env.PLATFORM_DB.prepare("DELETE FROM sandbox_workspace_blobs WHERE snapshot_id=?").bind(snapshotId),
      env.PLATFORM_DB.prepare("DELETE FROM sandbox_workspace_snapshots WHERE id=?").bind(snapshotId),
    ]).catch(() => undefined);
    if (error instanceof Error && error.message === "workspace_snapshot_limit") return fail("workspace_snapshot_limit", 413);
    return fail(error instanceof Error && error.message === "filesystem_scope_invalid" ? "filesystem_scope_invalid" : "workspace_snapshot_failed", 503);
  }
  return response({ snapshot: { id: snapshotId, filesystemId: fs.id, branch: fs.branch, consistency: fs.consistency, ...(coordinatorRevision === null ? {} : { revision: coordinatorRevision }), entries, expiresAt } });
}

async function blob(request: Request, env: BridgeEnv, actor: { tenantId: string; userId: string }, blobId: string): Promise<Response> {
  if (!env.SCRIPTS_R2 || !/^swb_[0-9a-f-]{36}$/.test(blobId)) return fail("blob_not_found", 404);
  const row = await env.PLATFORM_DB.prepare(`SELECT b.object_key,b.sha256,b.size_bytes,f.project_id,f.space_id FROM sandbox_workspace_blobs b
    JOIN sandbox_filesystems f ON f.id=b.filesystem_id WHERE b.id=? AND b.tenant_id=? AND f.owner_id=? AND f.status='active' AND b.expires_at>?
      AND NOT EXISTS (SELECT 1 FROM workspace_erasure_tombstones t WHERE t.tenant_id=f.tenant_id AND t.space_id=f.space_id AND t.project_id=f.project_id)`)
    .bind(blobId, actor.tenantId, actor.userId, new Date().toISOString()).first<{ object_key: string; sha256: string; size_bytes: number; project_id: string | null; space_id: string | null }>();
  if (!row) return fail("blob_not_found", 404);
  // These blobs are immutable, short-lived transfer data, never canonical workspace files.
  if (request.method === "GET") {
    const object = await readBytesWithHash(env.SCRIPTS_R2, row.object_key, MAX_FILE_BYTES);
    if (!object || object.bytes.byteLength !== row.size_bytes || object.hash !== row.sha256) return fail("blob_unavailable", 404);
    if (row.project_id && row.space_id && await workspaceErased(env, { tenant_id: actor.tenantId, space_id: row.space_id, project_id: row.project_id })) return fail("workspace_erased", 410);
    return new Response(object.bytes, { headers: { "content-type": object.contentType ?? "application/octet-stream", "content-length": String(row.size_bytes), "x-content-sha256": row.sha256, "cache-control": "no-store" } });
  }
  return fail("method_not_allowed", 405);
}

async function stage(request: Request, env: BridgeEnv, actor: { tenantId: string; userId: string }): Promise<Response> {
  if (!env.SCRIPTS_R2) return fail("workspace_storage_unavailable", 503);
  const input = await parseJson(request, {} as { filesystemId?: unknown; snapshotId?: unknown; sha256?: unknown; contentBase64?: unknown; executable?: unknown; contentType?: unknown }, MAX_STAGE_REQUEST_BYTES);
  const fs = await filesystem(env, input.filesystemId, actor.tenantId, actor.userId);
  if (!fs) return fail("filesystem_not_found", 404);
  // Staging remains outside the canonical workspace namespace.
  if (typeof input.snapshotId !== "string" || typeof input.sha256 !== "string" || !HASH.test(input.sha256) || typeof input.contentBase64 !== "string" ||
      (input.executable !== undefined && typeof input.executable !== "boolean") || (input.contentType !== undefined && !validateWorkspaceContentType(input.contentType))) return fail("invalid_blob", 400);
  const snap = await env.PLATFORM_DB.prepare("SELECT id FROM sandbox_workspace_snapshots WHERE id=? AND filesystem_id=? AND tenant_id=? AND status IN ('active','published') AND expires_at>?")
    .bind(input.snapshotId, fs.id, actor.tenantId, new Date().toISOString()).first();
  if (!snap) return fail("snapshot_not_found", 404);
  let bytes: Uint8Array;
  try { bytes = unb64(input.contentBase64); } catch { return fail("invalid_blob", 400); }
  if (bytes.byteLength > MAX_FILE_BYTES || await sha256(bytes) !== input.sha256) return fail("blob_integrity_failed", 400);
  const usage = await env.PLATFORM_DB.prepare("SELECT COUNT(*) AS blobs,SUM(size_bytes) AS bytes FROM sandbox_workspace_blobs WHERE snapshot_id=?").bind(input.snapshotId)
    .first<{ blobs: number; bytes: number | null }>();
  if ((usage?.blobs ?? 0) >= MAX_FILES * 2 || (usage?.bytes ?? 0) + bytes.byteLength > MAX_SNAPSHOT_BYTES) return fail("workspace_snapshot_limit", 413);
  const blobId = `swb_${crypto.randomUUID()}`;
  const now = new Date(); const createdAt = now.toISOString(); const expiresAt = new Date(now.getTime() + SNAPSHOT_TTL_MS).toISOString();
  const objectKey = `sandbox-workspace-bridge/${actor.tenantId}/${fs.id}/${blobId}`;
  const executable = input.executable === true;
  await env.SCRIPTS_R2.put(objectKey, bytes, { onlyIf: { etagDoesNotMatch: "*" }, customMetadata: { sha256: input.sha256, filesystemId: fs.id, executable: String(executable) }, ...(typeof input.contentType === "string" ? { httpMetadata: { contentType: input.contentType } } : {}) });
  try {
    const inserted = await conditionalBlobInsert(env, { id: blobId, tenantId: actor.tenantId, filesystemId: fs.id, snapshotId: input.snapshotId, objectKey, sha256: input.sha256, size: bytes.byteLength, executable, createdAt, expiresAt }).run();
    if (inserted.meta.changes !== 1) {
      await env.SCRIPTS_R2.delete(objectKey).catch(() => undefined);
      return fail("workspace_erased", 410);
    }
    if (await workspaceErased(env, fs)) {
      await env.SCRIPTS_R2.delete(objectKey).catch(() => undefined);
      await env.PLATFORM_DB.prepare("DELETE FROM sandbox_workspace_blobs WHERE id=?").bind(blobId).run().catch(() => undefined);
      return fail("workspace_erased", 410);
    }
  } catch {
    await env.SCRIPTS_R2.delete(objectKey).catch(() => undefined);
    return fail("workspace_blob_persistence_failed", 503);
  }
  return response({ blobId, sha256: input.sha256, size: bytes.byteLength });
}

async function publish(request: Request, env: BridgeEnv, actor: { tenantId: string; userId: string }): Promise<Response> {
  if (!env.SCRIPTS_R2 || (!env.CONCURRENCY_DO && !(env.UNIFIED_WORKSPACE_ENABLED === "true" && env.WORKSPACE_COORDINATOR))) return fail("workspace_publication_unavailable", 503);
  const input = await parseJson(request, {} as { filesystemId?: unknown; computerId?: unknown; snapshotId?: unknown; idempotencyKey?: unknown; changes?: unknown }, MAX_PUBLICATION_REQUEST_BYTES);
  const fs = await filesystem(env, input.filesystemId, actor.tenantId, actor.userId);
  if (!fs) return fail("filesystem_not_found", 404);
  const unified = env.UNIFIED_WORKSPACE_ENABLED === "true" && !!fs.project_id;
  if (typeof input.computerId !== "string" || typeof input.snapshotId !== "string" || typeof input.idempotencyKey !== "string" || input.idempotencyKey.length < 1 || input.idempotencyKey.length > 200 || !Array.isArray(input.changes) || input.changes.length > MAX_PUBLICATION_CHANGES) return fail("invalid_publication", 400);
  const changes = input.changes as Change[];
  const seen = new Set<string>();
  for (const change of changes) if (!change || !portablePath(change.path) || seen.has(change.path) || (change.executable !== undefined && typeof change.executable !== "boolean") || !(change.expectedHash === null || (typeof change.expectedHash === "string" && HASH.test(change.expectedHash))) || !(change.blobId === null || (typeof change.blobId === "string" && /^swb_[0-9a-f-]{36}$/.test(change.blobId)))) return fail("invalid_publication", 400); else seen.add(change.path);
  const encodedChanges = JSON.stringify({ snapshotId: input.snapshotId, changes });
  const replay = await env.PLATFORM_DB.prepare("SELECT id,status,changes_json,applied_paths_json,conflicts_json,publication_mode FROM sandbox_publications WHERE tenant_id=? AND filesystem_id=? AND idempotency_key=?")
    .bind(actor.tenantId, fs.id, input.idempotencyKey).first<{ id: string; status: string; changes_json: string; applied_paths_json: string; conflicts_json: string; publication_mode?: string }>();
  if (replay && replay.changes_json !== encodedChanges) return fail("idempotency_conflict", 409);
  if (replay && replay.status !== "pending") return response({ publication: { id: replay.id, status: replay.status, appliedPaths: JSON.parse(replay.applied_paths_json), conflicts: JSON.parse(replay.conflicts_json) } }, replay.status === "published" ? 200 : 409);
  if (replay && replay.status === "pending" && replay.publication_mode !== (unified ? "coordinator" : "legacy")) return fail("publication_recovery_mode_changed", 503);
  const snapshot = await env.PLATFORM_DB.prepare(replay
    ? "SELECT id,coordinator_revision FROM sandbox_workspace_snapshots WHERE id=? AND tenant_id=? AND filesystem_id=? AND computer_id=? AND status IN ('active','published')"
    : "SELECT id,coordinator_revision FROM sandbox_workspace_snapshots WHERE id=? AND tenant_id=? AND filesystem_id=? AND computer_id=? AND status IN ('active','published') AND expires_at>?")
    .bind(...(replay ? [input.snapshotId, actor.tenantId, fs.id, input.computerId] : [input.snapshotId, actor.tenantId, fs.id, input.computerId, new Date().toISOString()])).first();
  if (!snapshot) return fail("snapshot_not_found", 404);
  const pinnedRevision = (snapshot as { coordinator_revision?: number | null }).coordinator_revision ?? null;
  if (unified && !Number.isSafeInteger(pinnedRevision)) return fail("snapshot_revision_missing", 409);
  // Validate the snapshot baseline and all staged blobs before reserving the idempotency key.
  const baseline = await env.PLATFORM_DB.prepare("SELECT path,sha256,executable FROM sandbox_workspace_snapshot_entries WHERE snapshot_id=?").bind(input.snapshotId).all<{ path: string; sha256: string; executable: number }>();
  const hashes = new Map((baseline.results ?? []).map((entry) => [entry.path, entry.sha256]));
  const modes = new Map((baseline.results ?? []).map((entry) => [entry.path, entry.executable === 1]));
  for (const change of changes) {
    if ((hashes.get(change.path) ?? null) !== change.expectedHash) return fail("snapshot_baseline_mismatch", 409);
    if (change.blobId) {
      const blob = await env.PLATFORM_DB.prepare(replay
        ? "SELECT object_key,sha256,executable FROM sandbox_workspace_blobs WHERE id=? AND tenant_id=? AND filesystem_id=? AND snapshot_id=?"
        : "SELECT object_key,sha256,executable FROM sandbox_workspace_blobs WHERE id=? AND tenant_id=? AND filesystem_id=? AND snapshot_id=? AND expires_at>?")
        .bind(...(replay ? [change.blobId, actor.tenantId, fs.id, input.snapshotId] : [change.blobId, actor.tenantId, fs.id, input.snapshotId, new Date().toISOString()])).first<{ object_key: string; sha256: string; executable: number }>();
      if (!blob) return fail("blob_not_found", 404);
    }
  }
  const id = replay?.id ?? `pub_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  if (!replay) {
    try {
      await env.PLATFORM_DB.prepare("INSERT INTO sandbox_publications (id,tenant_id,filesystem_id,computer_id,branch,status,changes_json,applied_paths_json,conflicts_json,created_at,updated_at,idempotency_key,snapshot_id,publication_mode) VALUES (?,?,?,?,?,'pending',?,'[]','[]',?,?,?,?,?)")
        .bind(id, actor.tenantId, fs.id, input.computerId, fs.branch, encodedChanges, now, now, input.idempotencyKey, input.snapshotId, unified ? "coordinator" : "legacy").run();
    } catch {
      const raced = await env.PLATFORM_DB.prepare("SELECT id,status,changes_json,applied_paths_json,conflicts_json,publication_mode FROM sandbox_publications WHERE tenant_id=? AND filesystem_id=? AND idempotency_key=?")
        .bind(actor.tenantId, fs.id, input.idempotencyKey).first<{ id: string; status: string; changes_json: string; applied_paths_json: string; conflicts_json: string; publication_mode?: string }>();
      if (!raced) return fail("publication_journal_unavailable", 503);
      if (raced.changes_json !== encodedChanges) return fail("idempotency_conflict", 409);
      if (raced.status === "pending" && raced.publication_mode !== (unified ? "coordinator" : "legacy")) return fail("publication_recovery_mode_changed", 503);
      return response({ publication: { id: raced.id, status: raced.status, appliedPaths: JSON.parse(raced.applied_paths_json), conflicts: JSON.parse(raced.conflicts_json) } }, raced.status === "published" ? 200 : 409);
    }
  }
  try {
    for (const change of changes) if (change.blobId) await env.PLATFORM_DB.prepare("INSERT OR IGNORE INTO sandbox_workspace_publication_blobs (publication_id,blob_id) VALUES (?,?)").bind(id, change.blobId).run();
  } catch { return fail("publication_journal_unavailable", 503); }
  if (unified) {
    if (!fs.project_id || !fs.space_id || !env.WORKSPACE_COORDINATOR) return fail("workspace_publication_unavailable", 503);
    const scope: WorkspaceScope = { tenantId: actor.tenantId, spaceId: fs.space_id, projectId: fs.project_id, jurisdiction: env.DATA_JURISDICTION === "eu" ? "eu" : "global" };
    const uploads: Array<{ change: (typeof changes)[number]; staged: { object_key: string; sha256: string; executable: number } | null }> = [];
    for (const change of changes) {
      if (!change.blobId) { uploads.push({ change, staged: null }); continue; }
      const staged = await env.PLATFORM_DB.prepare("SELECT object_key,sha256,executable FROM sandbox_workspace_blobs WHERE id=? AND tenant_id=? AND filesystem_id=? AND snapshot_id=?")
        .bind(change.blobId, actor.tenantId, fs.id, input.snapshotId).first<{ object_key: string; sha256: string; executable: number }>();
      if (!staged) return fail("blob_not_found", 404);
      uploads.push({ change, staged });
    }
    const opened = await coordinatorRequest(env, scope, "/v1/open", { body: { scope, branch: fs.branch, actorId: actor.userId, runtimeId: "sandbox-workspace-bridge", allocationGeneration: 1, mode: "checked_handoff" } });
    if (!opened.ok) return new Response(opened.body, { status: opened.status, headers: { "content-type": "application/json" } });
    const session = await opened.json() as { session?: { id?: string; fence?: number }; head?: WorkspaceHead };
    const sessionId = session.session?.id;
    const fence = session.session?.fence;
    try {
      if (!sessionId || !Number.isSafeInteger(fence) || session.head?.revision !== pinnedRevision) return fail("workspace_head_changed", 409);
      // Files go up one at a time as raw bytes; the stage then names them by hash.
      const stageId = `sandbox-${id.replace(/[^A-Za-z0-9._:-]/g, "-")}`;
      const session_ = { sessionId, runtimeId: "sandbox-workspace-bridge", allocationGeneration: 1, fence: fence as number };
      const stagedChanges: Array<{ path: string; expectedHash: string | null; contentBase64?: null; stagedSha256?: string; executable?: boolean; contentType?: string }> = [];
      for (const { change, staged } of uploads) {
        if (!staged) { stagedChanges.push({ path: change.path, expectedHash: change.expectedHash, contentBase64: null }); continue; }
        const content = await readBytesWithHash(env.SCRIPTS_R2!, staged.object_key, MAX_FILE_BYTES);
        if (!content || content.hash !== staged.sha256) return fail("blob_integrity_failed", 409);
        const query = new URLSearchParams({ ...session_, allocationGeneration: "1", fence: String(fence), stageId });
        const uploaded = await coordinatorRequest(env, scope, `/v1/stage-blob?${query}`, { bytes: content.bytes });
        if (!uploaded.ok) return new Response(uploaded.body, { status: uploaded.status, headers: { "content-type": "application/json" } });
        stagedChanges.push({ path: change.path, expectedHash: change.expectedHash, stagedSha256: content.hash, executable: change.executable ?? modes.get(change.path) ?? staged.executable === 1,
          contentType: content.contentType ?? inferWorkspaceContentType(change.path) });
      }
      const staging = await coordinatorRequest(env, scope, "/v1/stage", { body: { ...session_, stageId, changes: stagedChanges } });
      if (!staging.ok) return new Response(staging.body, { status: staging.status, headers: { "content-type": "application/json" } });
      const committed = await coordinatorRequest(env, scope, "/v1/checkpoint", { body: { ...session_, baseRevision: pinnedRevision, idempotencyKey: stageId, stageId } });
      const payload = await parseJson(committed, {} as { publication?: { status?: string; revision?: number; appliedPaths?: string[]; conflicts?: Array<{ path: string; expectedHash: string | null; actualHash: string | null }> } });
      if (!committed.ok && committed.status !== 409) return new Response(JSON.stringify(payload), { status: committed.status, headers: { "content-type": "application/json" } });
      const conflicts = payload.publication?.conflicts ?? [];
      const status = payload.publication?.status === "published" || payload.publication?.status === "noop" ? "published" : "conflicted";
      const applied = payload.publication?.appliedPaths ?? [];
      await env.PLATFORM_DB.prepare("UPDATE sandbox_publications SET status=?,applied_paths_json=?,conflicts_json=?,updated_at=? WHERE id=?")
        .bind(status, JSON.stringify(applied), JSON.stringify(conflicts), new Date().toISOString(), id).run();
      if (status === "published") await env.PLATFORM_DB.prepare("UPDATE sandbox_workspace_snapshots SET status='published' WHERE id=?").bind(input.snapshotId).run();
      return response({ publication: { id, status, appliedPaths: applied, conflicts, ...(payload.publication?.revision === undefined ? {} : { revision: payload.publication.revision }) } }, status === "published" ? 200 : 409);
    } finally {
      if (sessionId) await coordinatorRequest(env, scope, "/v1/close", { body: { sessionId, runtimeId: "sandbox-workspace-bridge" } }).catch(() => undefined);
    }
  }
  const concurrency = env.CONCURRENCY_DO;
  if (!concurrency) return fail("workspace_publication_unavailable", 503);
  const publishLegacy = async (): Promise<Response> => {
  const applied: string[] = [];
  const conflicts: Array<{ path: string; expectedHash: string | null; actualHash: string | null }> = [];
  const prefix = workspacePrefix(fs);
  for (const change of changes) {
    const path = change.path;
    const key = prefix + path;
    const lockKey = `lock:${fs.space_id}:${fs.project_id ?? "_"}:workspace-file:${key}`;
    const holderId = `sandbox-publication:${id}`;
    const stub = concurrency.get(concurrency.idFromName(lockKey));
    const acquired = await traced(stub).fetch(new Request("http://concurrency-do/lock/acquire", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: lockKey, holderId, ttlMs: 30_000 }) }));
    const lease = await parseJson(acquired, {} as { acquired?: boolean; fencingToken?: number });
    if (!acquired.ok || !lease.acquired || !lease.fencingToken) return fail("workspace_lock_unavailable", 503);
    try {
      let contentBase64: string | undefined;
      let newHash: string | null = null;
      if (change.blobId) {
        const staged = await env.PLATFORM_DB.prepare("SELECT object_key,sha256,executable FROM sandbox_workspace_blobs WHERE id=? AND tenant_id=? AND filesystem_id=? AND snapshot_id=?")
          .bind(change.blobId, actor.tenantId, fs.id, input.snapshotId).first<{ object_key: string; sha256: string; executable: number }>();
        if (!staged) return fail("blob_not_found", 404);
        const stagedObject = await readBytesWithHash(env.SCRIPTS_R2!, staged.object_key, MAX_FILE_BYTES);
        if (!stagedObject || stagedObject.hash !== staged.sha256) return fail("blob_integrity_failed", 409);
        contentBase64 = b64(stagedObject.bytes);
        newHash = stagedObject.hash;
        const executable = change.executable ?? modes.get(path) ?? staged.executable === 1;
        // Operator precedence is explicit here: the staged blob's mode is the default only
        // for a newly created file with no mode in the snapshot.
        change.executable = executable;
      }
      const current = await readBytesWithHash(env.SCRIPTS_R2!, key, MAX_FILE_BYTES);
      if ((current?.hash ?? null) === newHash) { applied.push(path); continue; }
      const result = await traced(stub).fetch(new Request("http://concurrency-do/workspace/publish", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: lockKey, holderId, fencingToken: lease.fencingToken, path: key, operation: change.blobId ? "write" : "delete", expectedHash: change.expectedHash, ...(contentBase64 ? { contentBase64 } : {}), metadata: { source: "sandbox-workspace-bridge", workspaceBranch: fs.branch, ...(change.blobId ? { executable: String(change.executable === true) } : {}) } }) }));
      if (result.status === 409) {
        const actual = await readBytesWithHash(env.SCRIPTS_R2!, key, MAX_FILE_BYTES);
        conflicts.push({ path, expectedHash: change.expectedHash, actualHash: actual?.hash ?? null });
        continue;
      }
      if (!result.ok) return fail("workspace_publication_recovery_required", 503);
      applied.push(path);
    } finally {
      await traced(stub).fetch(new Request("http://concurrency-do/lock/release", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: lockKey, holderId, fencingToken: lease.fencingToken }) })).catch(() => undefined);
    }
  }
  const status = conflicts.length ? "conflicted" : "published";
  await env.PLATFORM_DB.prepare("UPDATE sandbox_publications SET status=?,applied_paths_json=?,conflicts_json=?,updated_at=? WHERE id=?")
    .bind(status, JSON.stringify(applied), JSON.stringify(conflicts), new Date().toISOString(), id).run();
  if (!conflicts.length) await env.PLATFORM_DB.prepare("UPDATE sandbox_workspace_snapshots SET status='published' WHERE id=?").bind(input.snapshotId).run();
  return response({ publication: { id, status, appliedPaths: applied, conflicts } }, conflicts.length ? 409 : 200);
  };
  if (!fs.project_id || !fs.space_id) return publishLegacy();
  const gateKey = `lock:${fs.space_id}:${fs.project_id}:workspace-migration-barrier`;
  const gate = concurrency.get(concurrency.idFromName(gateKey));
  const holderId = `sandbox-bridge:${id}:${crypto.randomUUID()}`.slice(0, 128);
  const acquired = await traced(gate).fetch(new Request("http://concurrency-do/locks/acquire", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: gateKey, holderId, ttlMs: 10 * 60_000 }) }));
  const lease = await parseJson(acquired, {} as { acquired?: boolean; fencingToken?: number });
  if (!acquired.ok || !lease.acquired || !lease.fencingToken) return fail("workspace_migration_barrier_busy", 423);
  try {
    const scope: WorkspaceScope = { tenantId: actor.tenantId, spaceId: fs.space_id, projectId: fs.project_id, jurisdiction: env.DATA_JURISDICTION === "eu" ? "eu" : "global" };
    const migrationStatus = await coordinatorRequest(env, scope, "/v1/migration/status", {});
    if (!migrationStatus.ok) return fail("workspace_migration_status_unavailable", 503);
    const statusBody = await migrationStatus.json() as { migration?: unknown };
    if (statusBody.migration) return fail("workspace_legacy_migration_barrier_active", 423);
    return await publishLegacy();
  } finally {
    await traced(gate).fetch(new Request("http://concurrency-do/locks/release", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: gateKey, holderId, fencingToken: lease.fencingToken }) })).catch(() => undefined);
  }
}

export async function handleSandboxWorkspaceBridge(request: Request, env: BridgeEnv): Promise<Response> {
  const actor = await authorize(request, env);
  if (actor instanceof Response) return actor;
  const path = new URL(request.url).pathname;
  if (request.method === "POST" && path === "/internal/sandbox-workspaces/snapshot") return snapshot(request, env, actor);
  if (request.method === "POST" && path === "/internal/sandbox-workspaces/blobs") return stage(request, env, actor);
  const match = path.match(/^\/internal\/sandbox-workspaces\/blobs\/(swb_[0-9a-f-]{36})$/);
  if (request.method === "GET" && match) return blob(request, env, actor, match[1] ?? "");
  if (request.method === "POST" && path === "/internal/sandbox-workspaces/publish") return publish(request, env, actor);
  return fail("not_found", 404);
}

/** Reconcile bounded pending canonical publications by replaying only their stable coordinator
 * checkpoint idempotency key. Legacy publications can include R2 side effects, so they are never
 * automatically replayed after an indeterminate response. */
export async function reconcilePendingWorkspacePublications(
  env: BridgeEnv,
  limit = 20,
): Promise<{ scanned: number; resolved: number; indeterminate: number; deferred: number }> {
  const boundedLimit = Number.isInteger(limit) ? Math.min(100, Math.max(1, limit)) : 20;
  if (env.UNIFIED_WORKSPACE_ENABLED !== "true" || !env.WORKSPACE_COORDINATOR || !env.SCRIPTS_R2) {
    return { scanned: 0, resolved: 0, indeterminate: 0, deferred: 0 };
  }
  const { results } = await env.PLATFORM_DB.prepare(`SELECT p.id,p.tenant_id,p.filesystem_id,p.computer_id,p.snapshot_id,
      p.idempotency_key,p.changes_json,c.owner_id,f.project_id,f.space_id
    FROM sandbox_publications p JOIN sandbox_filesystems f ON f.id=p.filesystem_id
    JOIN sandbox_computers c ON c.id=p.computer_id
    WHERE p.status='pending' AND p.publication_mode='coordinator' AND f.status='active' AND f.project_id IS NOT NULL
      AND c.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM workspace_erasure_tombstones t WHERE t.tenant_id=f.tenant_id AND t.space_id=f.space_id AND t.project_id=f.project_id)
    ORDER BY p.created_at,p.id LIMIT ?`).bind(boundedLimit).all<{
      id: string; tenant_id: string; filesystem_id: string; computer_id: string; snapshot_id: string;
      idempotency_key: string; changes_json: string; owner_id: string; project_id: string; space_id: string;
    }>();
  const result = { scanned: 0, resolved: 0, indeterminate: 0, deferred: 0 };
  for (const row of results ?? []) {
    result.scanned++;
    let encoded: { snapshotId?: unknown; changes?: unknown };
    try { encoded = JSON.parse(row.changes_json) as typeof encoded; }
    catch { result.deferred++; continue; }
    if (typeof encoded.snapshotId !== "string" || !Array.isArray(encoded.changes) || !row.idempotency_key) {
      result.deferred++;
      continue;
    }
    const scope: WorkspaceScope = {
      tenantId: row.tenant_id, spaceId: row.space_id, projectId: row.project_id,
      jurisdiction: env.DATA_JURISDICTION === "eu" ? "eu" : "global",
    };
    const replay = await publish(new Request("https://agents/internal/sandbox-workspaces/publish", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ filesystemId: row.filesystem_id, computerId: row.computer_id,
        snapshotId: encoded.snapshotId, idempotencyKey: row.idempotency_key, changes: encoded.changes }),
    }), env, { tenantId: row.tenant_id, userId: row.owner_id }).catch(() => null);
    if (!replay) { result.indeterminate++; continue; }
    const body = await parseJson(replay, {} as { publication?: { status?: string } });
    if (replay.ok && ["published", "conflicted"].includes(body.publication?.status ?? "")) result.resolved++;
    else if (replay.status >= 500 || replay.status === 409) result.indeterminate++;
    else result.deferred++;
  }
  return result;
}

export async function sweepExpiredWorkspaceBlobs(env: BridgeEnv): Promise<number> {
  if (!env.SCRIPTS_R2) return 0;
  const now = new Date().toISOString();
  await env.PLATFORM_DB.prepare("DELETE FROM sandbox_workspace_publication_blobs WHERE publication_id IN (SELECT id FROM sandbox_publications WHERE status!='pending')").run();
  const expired = await env.PLATFORM_DB.prepare("SELECT b.id,b.object_key FROM sandbox_workspace_blobs b WHERE b.expires_at<=? AND NOT EXISTS (SELECT 1 FROM sandbox_workspace_publication_blobs p WHERE p.blob_id=b.id) ORDER BY b.expires_at LIMIT 100").bind(now).all<{ id: string; object_key: string }>();
  if (expired.results?.length) {
    await env.SCRIPTS_R2.delete(expired.results.map((row) => row.object_key));
    for (const row of expired.results) {
      await env.PLATFORM_DB.batch([
        env.PLATFORM_DB.prepare("DELETE FROM sandbox_workspace_snapshot_entries WHERE blob_id=?").bind(row.id),
        env.PLATFORM_DB.prepare("DELETE FROM sandbox_workspace_blobs WHERE id=?").bind(row.id),
      ]);
    }
  }
  await env.PLATFORM_DB.prepare("DELETE FROM sandbox_workspace_snapshots WHERE expires_at<=? AND NOT EXISTS (SELECT 1 FROM sandbox_publications p WHERE p.snapshot_id=sandbox_workspace_snapshots.id AND p.status='pending') AND NOT EXISTS (SELECT 1 FROM sandbox_workspace_blobs b WHERE b.snapshot_id=sandbox_workspace_snapshots.id)").bind(now).run();
  return expired.results?.length ?? 0;
}
