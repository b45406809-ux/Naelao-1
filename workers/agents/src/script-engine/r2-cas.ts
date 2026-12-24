
/** Shared SHA-256/ETag compare-and-swap primitives for mutable R2 projections. */

interface WorkspaceCasEnv {
  runId?: string;
  spaceId?: string;
  projectId?: string;
  groupWorkspaceId?: string;
  groupGuestFileAccess?: "read_only" | "shared_files_add_only" | "edit_named_target" | "full";
  groupGuestTargetPath?: string;
  groupGuestApprovedPath?: string;
  assertGroupGuestAuthorityCurrent?: () => Promise<void>;
  withProjectWorkspaceMutation?<T>(operation: () => Promise<T>): Promise<T>;
  workspaceManifestRead?: () => Promise<unknown>;
  publishWorkspaceChecked?: (input: { key: string; bytes: Uint8Array | null; expectedHash: string | null; contentType?: string }) => Promise<{ hash: string | null; revision: number; deleted: boolean }>;
  validateWorkspaceMutation?: (input: { key: string; bytes: Uint8Array; runId?: string }) => Promise<void>;
  lockGateway?: {
    acquire(input: { key: string; holderId: string; limit: number; ttlMs?: number }): Promise<{ granted: boolean; fencingToken?: number; heldBy?: string }>;
    publishWorkspace?(input: {
      key: string; holderId: string; fencingToken: number; path: string; operation: "write" | "delete";
      expectedHash: string | null; contentBase64?: string; metadata?: Record<string, string>; contentType?: string;
    }): Promise<{ hash?: string; etag?: string; deleted?: boolean; fencingToken: number }>;
    release(input: { key: string; holderId: string; fencingToken?: number }): Promise<void>;
  };
}

const encoder = new TextEncoder();
const EMPTY_HASH = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

function rejectLegacyUnifiedWorkspaceWrite(env: WorkspaceCasEnv, key: string): void {
  if (!env.workspaceManifestRead || !env.spaceId || !env.projectId) return;
  const prefix = `spaces/${env.spaceId}/projects/${env.projectId}/workspace/`;
  if (key.startsWith(prefix)) throw new Error("workspace_write_requires_checked_publication");
}

function requireProjectWorkspaceMutationBarrier(env: WorkspaceCasEnv, key: string): void {
  const match = key.match(/^spaces\/([^/]+)\/projects\/([^/]+)\/workspace\//);
  if (!match) return;
  if (env.spaceId !== match[1] || env.projectId !== match[2]) {
    throw new Error("workspace_project_scope_mismatch");
  }
  if (!env.publishWorkspaceChecked && !env.withProjectWorkspaceMutation) {
    throw new Error("workspace_project_mutation_barrier_unavailable");
  }
}

/** Group guest authority is server-derived and applies only to the isolated group prefix.
 *  This check sits below every workspace writer, including copy/move and file-manager paths. */
function requireGroupGuestMutation(env: WorkspaceCasEnv, key: string, expectedHash: string | null, operation: "write" | "delete"): boolean {
  if (!env.groupGuestFileAccess) return false;
  if (!env.spaceId || !env.groupWorkspaceId) throw new Error("group_workspace_write_authority_missing");
  const prefix = `spaces/${env.spaceId}/groups/${env.groupWorkspaceId}/workspace/`;
  if (!key.startsWith(prefix)) throw new Error("group_guest_workspace_scope_mismatch");
  const relativePath = key.slice(prefix.length);
  if (!relativePath || relativePath.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new Error("group_guest_workspace_path_invalid");
  }
  if (env.groupGuestFileAccess === "read_only") throw new Error("group_guest_workspace_read_only");
  if (env.groupGuestFileAccess === "shared_files_add_only" && (operation !== "write" || expectedHash !== null)) {
    throw new Error("group_guest_shared_files_create_only");
  }
  if (env.groupGuestFileAccess === "edit_named_target") {
    const target = env.groupGuestTargetPath;
    if (relativePath !== env.groupGuestApprovedPath && (!target || (relativePath !== target && !relativePath.startsWith(`${target}/`)))) {
      throw new Error("group_guest_named_target_scope_mismatch");
    }
    if (operation !== "write") throw new Error("group_guest_named_target_operation_denied");
  }
  return true;
}

export interface CasWriteResult { hash: string; etag: string }
export interface CasReadResult { bytes: Uint8Array; hash: string; etag: string; metadata: Record<string, string>; contentType?: string }

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(bytes.length, offset + chunkSize)));
  }
  return btoa(binary);
}

/** Production project-workspace publication passes through the same ConcurrencyDO that owns
 *  the fenced lease. Local isolated tests retain the conditional R2 path. */
export async function publishWorkspaceBytesCas(
  env: WorkspaceCasEnv,
  bucket: R2Bucket,
  key: string,
  bytes: Uint8Array,
  expectedHash: string | null,
  metadata: Record<string, string> = {},
  httpMetadata?: R2HTTPMetadata,
): Promise<CasWriteResult> {
  const publish = async (): Promise<CasWriteResult> => {
    const groupGuestMutation = requireGroupGuestMutation(env, key, expectedHash, "write");
    requireProjectWorkspaceMutationBarrier(env, key);
    if(env.validateWorkspaceMutation) await env.validateWorkspaceMutation({key,bytes,...(env.runId?{runId:env.runId}:{})});
    if (groupGuestMutation) {
      if (!env.assertGroupGuestAuthorityCurrent) throw new Error("group_guest_authority_revalidation_unavailable");
      await env.assertGroupGuestAuthorityCurrent();
    }
    // Group workspaces are R2 projections, not branches in a bot owner's private project
    // coordinator. Bypass a project-scoped checked publisher if one is present on the run.
    if (groupGuestMutation) return putBytesCas(bucket, key, bytes, expectedHash, metadata, httpMetadata);
    if (env.publishWorkspaceChecked) {
      const result = await env.publishWorkspaceChecked({ key, bytes, expectedHash, ...(httpMetadata?.contentType ? { contentType: httpMetadata.contentType } : {}) });
      if (!result.hash || !Number.isSafeInteger(result.revision)) throw new Error("workspace_checked_publication_unconfirmed");
      return { hash: result.hash, etag: `revision:${result.revision}` };
    }
    rejectLegacyUnifiedWorkspaceWrite(env, key);
    const gateway = env.lockGateway;
    if (!gateway?.publishWorkspace || !env.runId) return putBytesCas(bucket, key, bytes, expectedHash, metadata, httpMetadata);
    const lockKey = `workspace-file:${key}`;
    const lease = await gateway.acquire({ key: lockKey, holderId: env.runId, limit: 1, ttlMs: 30_000 });
    if (!lease.granted || !Number.isSafeInteger(lease.fencingToken) || !lease.fencingToken) {
      throw new Error(`Workspace lease unavailable for '${key}'${lease.heldBy ? ` (held by ${lease.heldBy})` : ""}`);
    }
    try {
      const result = await gateway.publishWorkspace({
        key: lockKey, holderId: env.runId, fencingToken: lease.fencingToken, path: key, operation: "write", expectedHash,
        contentBase64: encodeBase64(bytes), metadata, ...(httpMetadata?.contentType ? { contentType: httpMetadata.contentType } : {}),
      });
      if (!result.hash || result.fencingToken !== lease.fencingToken) throw new Error(`Workspace publication did not confirm its fenced revision: '${key}'`);
      return { hash: result.hash, etag: result.etag ?? "" };
    } finally { await gateway.release({ key: lockKey, holderId: env.runId, fencingToken: lease.fencingToken }); }
  };
  return env.withProjectWorkspaceMutation ? env.withProjectWorkspaceMutation(publish) : publish();
}

export async function deleteWorkspaceBytesCas(
  env: WorkspaceCasEnv,
  bucket: R2Bucket,
  key: string,
  expectedHash: string | null,
): Promise<{ deleted: boolean; etag?: string }> {
  const remove = async (): Promise<{ deleted: boolean; etag?: string }> => {
    const groupGuestMutation = requireGroupGuestMutation(env, key, expectedHash, "delete");
    requireProjectWorkspaceMutationBarrier(env, key);
    if (groupGuestMutation) {
      if (!env.assertGroupGuestAuthorityCurrent) throw new Error("group_guest_authority_revalidation_unavailable");
      await env.assertGroupGuestAuthorityCurrent();
    }
    if (env.publishWorkspaceChecked) {
      const result = await env.publishWorkspaceChecked({ key, bytes: null, expectedHash });
      if (!Number.isSafeInteger(result.revision)) throw new Error("workspace_checked_deletion_unconfirmed");
      return { deleted: result.deleted, etag: `revision:${result.revision}` };
    }
    rejectLegacyUnifiedWorkspaceWrite(env, key);
    const gateway = env.lockGateway;
    if (!gateway?.publishWorkspace || !env.runId) return deleteBytesCas(bucket, key, expectedHash);
    const lockKey = `workspace-file:${key}`;
    const lease = await gateway.acquire({ key: lockKey, holderId: env.runId, limit: 1, ttlMs: 30_000 });
    if (!lease.granted || !Number.isSafeInteger(lease.fencingToken) || !lease.fencingToken) throw new Error(`Workspace lease unavailable for '${key}'`);
    try {
      const result = await gateway.publishWorkspace({ key: lockKey, holderId: env.runId, fencingToken: lease.fencingToken, path: key, operation: "delete", expectedHash });
      if (result.fencingToken !== lease.fencingToken) throw new Error(`Workspace deletion did not confirm its fenced revision: '${key}'`);
      return { deleted: result.deleted === true, ...(result.etag ? { etag: result.etag } : {}) };
    } finally { await gateway.release({ key: lockKey, holderId: env.runId, fencingToken: lease.fencingToken }); }
  };
  return env.withProjectWorkspaceMutation ? env.withProjectWorkspaceMutation(remove) : remove();
}

export async function sha256Text(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export class R2CasConflictError extends Error {
  constructor(key: string) {
    super(`Conflict Error: '${key}' changed concurrently; re-read before writing`);
    this.name = "R2CasConflictError";
  }
}

async function observedHash(bucket: R2Bucket, key: string, head: R2Object): Promise<string | null> {
  if (head.customMetadata?.["deleted"] === "true") return null;
  const object = await bucket.get(key);
  if (!object) throw new R2CasConflictError(key);
  const actual = await sha256Bytes(new Uint8Array(await object.arrayBuffer()));
  const recorded = head.customMetadata?.["sha256"];
  if (recorded && recorded !== actual) throw new Error(`Workspace integrity check failed for '${key}'`);
  return actual;
}

export async function sha256Bytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function readBytesWithHash(bucket: R2Bucket, key: string, maximumBytes = Number.POSITIVE_INFINITY): Promise<CasReadResult | null> {
  const head = await bucket.head(key);
  if (!head || head.customMetadata?.["deleted"] === "true") return null;
  if (head.size > maximumBytes) throw new Error("r2_object_too_large");
  const object = await bucket.get(key);
  if (!object) return null;
  if (object.size > maximumBytes) throw new Error("r2_object_too_large");
  const bytes = new Uint8Array(await object.arrayBuffer());
  const hash = await sha256Bytes(bytes);
  if (head.customMetadata?.["sha256"] && head.customMetadata["sha256"] !== hash) throw new Error(`Workspace integrity check failed for '${key}'`);
  return {
    bytes,
    hash,
    etag: head.etag,
    metadata: head.customMetadata ?? {},
    ...(object.httpMetadata?.contentType ? { contentType: object.httpMetadata.contentType } : {}),
  };
}

/** One conditional R2 PUT is the publication point. ETags close the head/read/write race. */
export async function putBytesCas(
  bucket: R2Bucket,
  key: string,
  bytes: Uint8Array,
  expectedHash: string | null,
  metadata: Record<string, string> = {},
  httpMetadata?: R2HTTPMetadata,
): Promise<CasWriteResult> {
  const head = await bucket.head(key);
  const currentHash = head ? await observedHash(bucket, key, head) : null;
  if (currentHash !== expectedHash) throw new R2CasConflictError(key);
  const hash = await sha256Bytes(bytes);
  const written = await bucket.put(key, bytes, {
    // Keep a strictly increasing per-object revision timestamp even when two legitimate writes
    // happen within one clock millisecond. Consumers such as approval fingerprints can detect a
    // policy edit followed by a restore to the same content, despite an identical content ETag.
    customMetadata: {
      ...metadata,
      updatedAt: Math.max(Date.now(), nextMetadataTimestamp(head?.customMetadata?.["updatedAt"])).toString(),
      sha256: hash,
    },
    ...(httpMetadata ? { httpMetadata } : {}),
    ...(head ? { onlyIf: { etagMatches: head.etag } } : { onlyIf: { etagDoesNotMatch: "*" } }),
  });
  if (!written) throw new R2CasConflictError(key);
  return { hash, etag: written.etag };
}

function nextMetadataTimestamp(value: string | undefined): number {
  if (!value) return 0;
  const numeric = /^\d+$/.test(value) ? Number(value) : Date.parse(value);
  return Number.isFinite(numeric) ? numeric + 1 : 0;
}

/** R2 has conditional PUT but no conditional DELETE. A tombstone is therefore published with
 *  the same atomic ETag CAS as an update. Readers/listings must filter deleted=true. */
export async function deleteBytesCas(
  bucket: R2Bucket,
  key: string,
  expectedHash: string | null,
  metadata: Record<string, string> = {},
): Promise<{ deleted: boolean; etag?: string }> {
  const head = await bucket.head(key);
  const currentHash = head ? await observedHash(bucket, key, head) : null;
  if (currentHash !== expectedHash) throw new R2CasConflictError(key);
  if (currentHash === null) return { deleted: false };
  const written = await bucket.put(key, new Uint8Array(), {
    customMetadata: {
      ...metadata,
      updatedAt: Date.now().toString(),
      sha256: EMPTY_HASH,
      deleted: "true",
      deletedHash: currentHash,
    },
    onlyIf: { etagMatches: head!.etag },
  });
  if (!written) throw new R2CasConflictError(key);
  return { deleted: true, etag: written.etag };
}

export async function readTextWithHash(bucket: R2Bucket, key: string): Promise<{ text: string; hash: string } | null> {
  const value = await readBytesWithHash(bucket, key);
  if (!value) return null;
  return { text: new TextDecoder().decode(value.bytes), hash: value.hash };
}

export async function putTextCas(bucket: R2Bucket, key: string, text: string, expectedHash: string | null): Promise<{ hash: string }> {
  const result = await putBytesCas(bucket, key, encoder.encode(text), expectedHash);
  return { hash: result.hash };
}
import type { ScriptEngineEnv } from "./types.js";

