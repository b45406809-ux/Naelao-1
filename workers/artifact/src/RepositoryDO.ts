import { DurableObject } from "cloudflare:workers";
import { mintInternalToken, readBoundedRequestBytes, RequestBodyTooLargeError, upgradeInternalRequest } from "@naelao/http";
import { getDOName } from "@naelao/crypto";
import { applyDurableObjectJurisdiction } from "@naelao/security";
import {
  inferWorkspaceContentType,
  isInlineTextContentType,
  isAutomaticTextMergePath,
  findWorkspacePathCollisions,
  mergeThreeWayText,
  THREE_WAY_TEXT_MERGE_MAX_BYTES,
} from "@naelao/types";
import {
  type CommitRecord,
  type MergeConflictDetail,
  type MergeResolution,
  type RepositoryScope,
  type TreeEntry,
  commitBody,
  encodeGitObject,
  encodeTreeHierarchy,
  normalizePath,
  objectKey,
  sha256,
  validateMetadata,
} from "./repository.js";
import { traced, traceClass } from "../../../packages/tracing/src/index.js";

interface RepoState {
  initialized: boolean;
  head: string;
  refs: Record<string, string | null>;
  worktrees: Record<string, Record<string, TreeEntry>>;
  commits: Record<string, CommitRecord>;
  tags?: Record<string, { oid: string; target: string }>;
  temporary: string[];
}

type Entries = Record<string, TreeEntry>;

const RECONCILE_MAX_FILES = 1_000;
const COORDINATOR_MAX_FILE_BYTES = 20 * 1024 * 1024;
const COORDINATOR_MAX_PUBLICATION_BYTES = 24 * 1024 * 1024;
// Changes are base64 encoded in the internal commit request, so keep raw workspace
// content below half of the direct request-body ceiling to leave room for paths/metadata.
const RECONCILE_MAX_BYTES = 24 * 1024 * 1024;
// Reconciliation reads only files that changed, so these bound one pass's changes, not the project's size.
const RECONCILE_BATCH_BYTES = 8 * 1024 * 1024;
const RECONCILE_BATCH_FILES = 200;
const RECONCILE_MAX_CHANGED_FILES = 5_000;
const RECONCILE_MAX_LISTED_FILES = 20_000;
const GIT_DUAL_READ_MAX_FILES = 1_000;
const GIT_DUAL_READ_MAX_MISMATCHES = 50;

interface Env {
  REPOSITORY_OBJECTS: R2Bucket;
  /** Canonical mutable workspace files; Git refs/objects are a materialized projection. */
  WORKSPACE_R2?: R2Bucket;
  WORKSPACE_COORDINATOR?: DurableObjectNamespace;
  CONCURRENCY_DO?: DurableObjectNamespace;
  PLATFORM_SECRET?: string;
  DATA_JURISDICTION?: "eu";
  UNIFIED_WORKSPACE_ENABLED?: string;
  WORKSPACE_DUAL_READ_ENABLED?: string;
}
const EMPTY: RepoState = {
  initialized: false,
  head: "main",
  refs: {},
  worktrees: {},
  commits: {},
  tags: {},
  temporary: [],
};

function jsonError(message: string, status = 400): Response {
  return Response.json({ error: message }, { status });
}

export class RepositoryDO extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    applyDurableObjectJurisdiction(env as unknown as Record<string, unknown>, env.DATA_JURISDICTION, ["WORKSPACE_COORDINATOR"]);
  }

  private async state(): Promise<RepoState> {
    const sql = (
      this.ctx.storage as DurableObjectStorage & { sql?: SqlStorage }
    ).sql;
    if (sql) {
      this.ensureRepositorySchema(sql);
      const meta = sql.exec("SELECT initialized, head FROM repository_meta WHERE id = 1").toArray()[0] as { initialized: number; head: string } | undefined;
      if (!meta) {
        const legacy = sql.exec("SELECT json FROM repository_state WHERE id = 1").toArray()[0] as { json?: SqlStorageValue } | undefined;
        if (typeof legacy?.json === "string") {
          const migrated = JSON.parse(legacy.json) as RepoState;
          await this.save(migrated);
          return migrated;
        }
        return structuredClone(EMPTY);
      }
      const refs: RepoState["refs"] = {};
      const worktrees: RepoState["worktrees"] = {};
      const temporary: string[] = [];
      for (const row of sql.exec("SELECT name, target_oid, temporary FROM repository_refs").toArray() as Array<{ name: string; target_oid: string | null; temporary: number }>) {
        refs[row.name] = row.target_oid;
        worktrees[row.name] ??= {};
        if (row.temporary) temporary.push(row.name);
      }
      for (const row of sql.exec("SELECT branch, path, oid, size, hash FROM repository_worktree_entries").toArray() as Array<{ branch: string; path: string; oid: string; size: number; hash: string }>) {
        (worktrees[row.branch] ??= {})[row.path] = { path: row.path, oid: row.oid, size: row.size, hash: row.hash };
      }
      const commits: RepoState["commits"] = {};
      for (const row of sql.exec("SELECT oid, tree_oid, parent_oids, message, metadata_json, created_at FROM repository_commits").toArray() as Array<{ oid: string; tree_oid: string; parent_oids: string; message: string; metadata_json: string; created_at: string }>) {
        const parents = JSON.parse(row.parent_oids) as string[];
        commits[row.oid] = {
          oid: row.oid, tree: row.tree_oid, ...(parents[0] ? { parent: parents[0] } : {}), ...(parents.length ? { parents } : {}),
          message: row.message, metadata: JSON.parse(row.metadata_json) as CommitRecord["metadata"], createdAt: row.created_at, entries: {},
        };
      }
      for (const row of sql.exec("SELECT commit_oid, path, oid, size, hash FROM repository_commit_entries").toArray() as Array<{ commit_oid: string; path: string; oid: string; size: number; hash: string }>) {
        const commit = commits[row.commit_oid];
        if (commit) commit.entries[row.path] = { path: row.path, oid: row.oid, size: row.size, hash: row.hash };
      }
      const tags: NonNullable<RepoState["tags"]> = {};
      for (const row of sql.exec("SELECT name, oid, target FROM repository_tags").toArray() as Array<{ name: string; oid: string; target: string }>) tags[row.name] = { oid: row.oid, target: row.target };
      return { initialized: meta.initialized === 1, head: meta.head, refs, worktrees, commits, tags, temporary };
    }
    return (
      (await this.ctx.storage.get<RepoState>("repository")) ??
      structuredClone(EMPTY)
    );
  }
  private ensureRepositorySchema(sql: SqlStorage): void {
    sql.exec("CREATE TABLE IF NOT EXISTS repository_state (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS repository_meta (id INTEGER PRIMARY KEY CHECK (id = 1), initialized INTEGER NOT NULL, head TEXT NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS repository_refs (name TEXT PRIMARY KEY, target_oid TEXT, temporary INTEGER NOT NULL DEFAULT 0)");
    sql.exec("CREATE TABLE IF NOT EXISTS repository_worktree_entries (branch TEXT NOT NULL, path TEXT NOT NULL, oid TEXT NOT NULL, size INTEGER NOT NULL, hash TEXT NOT NULL, PRIMARY KEY(branch,path))");
    sql.exec("CREATE TABLE IF NOT EXISTS repository_commits (oid TEXT PRIMARY KEY, tree_oid TEXT NOT NULL, parent_oids TEXT NOT NULL, message TEXT NOT NULL, metadata_json TEXT NOT NULL, created_at TEXT NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS repository_commit_entries (commit_oid TEXT NOT NULL, path TEXT NOT NULL, oid TEXT NOT NULL, size INTEGER NOT NULL, hash TEXT NOT NULL, PRIMARY KEY(commit_oid,path))");
    sql.exec("CREATE INDEX IF NOT EXISTS idx_repository_commit_entries_blob ON repository_commit_entries(oid)");
    sql.exec("CREATE TABLE IF NOT EXISTS repository_tags (name TEXT PRIMARY KEY, oid TEXT NOT NULL, target TEXT NOT NULL)");
  }
  private async save(state: RepoState): Promise<void> {
    const sql = (
      this.ctx.storage as DurableObjectStorage & { sql?: SqlStorage }
    ).sql;
    if (sql) {
      this.ensureRepositorySchema(sql);
      const storage = this.ctx.storage as DurableObjectStorage & { transactionSync?: (fn: () => void) => void };
      const persist = () => {
        for (const table of ["repository_worktree_entries", "repository_commit_entries", "repository_commits", "repository_refs", "repository_tags"]) sql.exec(`DELETE FROM ${table}`);
        sql.exec("DELETE FROM repository_meta");
        sql.exec("INSERT INTO repository_meta (id, initialized, head) VALUES (1, ?, ?)", state.initialized ? 1 : 0, state.head);
        for (const [name, target] of Object.entries(state.refs)) sql.exec("INSERT INTO repository_refs (name,target_oid,temporary) VALUES (?,?,?)", name, target, state.temporary.includes(name) ? 1 : 0);
        for (const [branch, entries] of Object.entries(state.worktrees)) for (const entry of Object.values(entries)) sql.exec("INSERT INTO repository_worktree_entries (branch,path,oid,size,hash) VALUES (?,?,?,?,?)", branch, entry.path, entry.oid, entry.size, entry.hash);
        for (const commit of Object.values(state.commits)) {
          const parents = commit.parents ?? (commit.parent ? [commit.parent] : []);
          sql.exec("INSERT INTO repository_commits (oid,tree_oid,parent_oids,message,metadata_json,created_at) VALUES (?,?,?,?,?,?)", commit.oid, commit.tree, JSON.stringify(parents), commit.message, JSON.stringify(commit.metadata), commit.createdAt);
          for (const entry of Object.values(commit.entries)) sql.exec("INSERT INTO repository_commit_entries (commit_oid,path,oid,size,hash) VALUES (?,?,?,?,?)", commit.oid, entry.path, entry.oid, entry.size, entry.hash);
        }
        for (const [name, tag] of Object.entries(state.tags ?? {})) sql.exec("INSERT INTO repository_tags (name,oid,target) VALUES (?,?,?)", name, tag.oid, tag.target);
      };
      if (storage.transactionSync) storage.transactionSync(persist); else persist();
      return;
    }
    await this.ctx.storage.put("repository", state);
  }
  private scope(request: Request): RepositoryScope {
    return JSON.parse(
      request.headers.get("x-repository-scope") ?? "null"
    ) as RepositoryScope;
  }
  private async putObject(
    scope: RepositoryScope,
    oid: string,
    bytes: Uint8Array
  ): Promise<void> {
    const key = objectKey(scope, oid);
    const parsed = await this.parseVerifiedGitObject(oid, bytes);
    if (!parsed) throw new Error(`Git object verification failed before write: ${oid}`);
    if (!(await this.env.REPOSITORY_OBJECTS.head(key))) {
      await this.env.REPOSITORY_OBJECTS.put(key, bytes, { customMetadata: { oid } });
    }
    // R2 is the immutable object source of truth. Validate existing bytes too, including after a
    // concurrent content-addressed put, so an occupied key can never silently shadow bad data.
    await this.readVerifiedObject(scope, oid);
  }
  private async parseVerifiedGitObject(oid: string, bytes: Uint8Array): Promise<{ type: string; body: Uint8Array } | null> {
    const separator = bytes.indexOf(0);
    if (separator < 0) return null;
    const header = new TextDecoder().decode(bytes.slice(0, separator));
    const match = /^(blob|tree|commit|tag) (0|[1-9][0-9]*)$/.exec(header);
    if (!match || Number(match[2]) !== bytes.byteLength - separator - 1) return null;
    const body = bytes.slice(separator + 1);
    const encoded = await encodeGitObject(match[1] as "blob" | "tree" | "commit" | "tag", body);
    return encoded.oid === oid ? { type: match[1]!, body } : null;
  }
  private async readVerifiedObject(scope: RepositoryScope, oid: string): Promise<{ type: string; body: Uint8Array }> {
    const object = await this.env.REPOSITORY_OBJECTS.get(objectKey(scope, oid));
    if (!object) throw new Error(`Object missing: ${oid}`);
    const bytes = new Uint8Array(await object.arrayBuffer());
    const parsed = await this.parseVerifiedGitObject(oid, bytes);
    if (!parsed) throw new Error(`Git object integrity check failed: ${oid}`);
    return parsed;
  }
  private async collectUnreachableObjects(scope: RepositoryScope, state: RepoState): Promise<{ kept: number; deleted: number }> {
    const marked = new Set<string>();
    const visitTree = async (oid: string): Promise<void> => {
      if (marked.has(oid)) return;
      marked.add(oid);
      const object = await this.readVerifiedObject(scope, oid);
      if (object.type !== "tree") throw new Error(`Expected tree object: ${oid}`);
      for (let offset = 0; offset < object.body.length;) {
        const nul = object.body.indexOf(0, offset);
        if (nul < 0 || nul + 21 > object.body.length) throw new Error(`Malformed tree object: ${oid}`);
        const mode = new TextDecoder().decode(object.body.slice(offset, object.body.indexOf(32, offset)));
        const childOid = [...object.body.slice(nul + 1, nul + 21)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
        marked.add(childOid);
        if (mode === "40000" || mode === "040000") await visitTree(childOid);
        offset = nul + 21;
      }
    };
    const visitCommit = async (oid: string): Promise<void> => {
      if (marked.has(oid)) return;
      const commit = state.commits[oid];
      if (!commit) throw new Error(`Reachable commit metadata missing: ${oid}`);
      marked.add(oid);
      await visitTree(commit.tree);
      for (const parent of commit.parents ?? (commit.parent ? [commit.parent] : [])) await visitCommit(parent);
    };
    for (const oid of Object.values(state.refs)) if (oid) await visitCommit(oid);
    for (const tag of Object.values(state.tags ?? {})) {
      marked.add(tag.oid);
      await visitCommit(tag.target);
    }
    // Unsaved worktree edits are reachable state too; retain their blobs until the branch is
    // deleted, committed, or explicitly cleaned up.
    for (const entries of Object.values(state.worktrees)) for (const entry of Object.values(entries)) marked.add(entry.oid);

    const prefix = `repositories/${scope.tenantId}/${scope.spaceId}/${scope.projectId}/objects/`;
    let cursor: string | undefined;
    let kept = 0, deleted = 0;
    do {
      const page = await this.env.REPOSITORY_OBJECTS.list(cursor ? { prefix, cursor } : { prefix });
      for (const item of page.objects) {
        const split = item.key.lastIndexOf("/");
        const oid = `${item.key.slice(split - 2, split)}${item.key.slice(split + 1)}`;
        if (marked.has(oid)) kept++;
        else { await this.env.REPOSITORY_OBJECTS.delete(item.key); deleted++; }
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return { kept, deleted };
  }

  /** Journal Git-to-workspace publication before effects. Replay never overwrites a new writer. */
  private async publishWorkspaceState(scope: RepositoryScope, state: RepoState, branch: string, before: Entries): Promise<void> {
    if (!this.env.WORKSPACE_R2) { await this.save(state); return; }
    if (this.env.UNIFIED_WORKSPACE_ENABLED !== "true") {
      await this.withLegacyWorkspaceMutation(scope, async () => {
        await this.publishLegacyWorkspaceState(scope, state, branch, before);
      });
      return;
    }
    await this.publishLegacyWorkspaceState(scope, state, branch, before);
  }

  private async publishLegacyWorkspaceState(scope: RepositoryScope, state: RepoState, branch: string, before: Entries): Promise<void> {
    const after = state.worktrees[branch] ?? {};
    const changes = [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .filter(path => before[path]?.hash !== after[path]?.hash)
      .map(path => ({ path, expected: before[path]?.hash ?? null, next: after[path] ?? null }));
    if (this.env.UNIFIED_WORKSPACE_ENABLED === "true" && changes.length)
      throw new Error("workspace_publication_requires_coordinator");
    const root = `repositories/${scope.tenantId}/${scope.spaceId}/${scope.projectId}/publications/`;
    const key = root + crypto.randomUUID() + ".json";
    await this.env.REPOSITORY_OBJECTS.put(key, JSON.stringify({ scope, state, branch, changes }));
    await this.ctx.storage.put("workspace_publication", { key, scope });
    try { await this.replayWorkspacePublication(scope); }
    catch (error) {
      const message = error instanceof Error ? error.message : "Storage operation failed";
      throw new Error(message.startsWith("workspace_publication_") ? message : `workspace_publication_interrupted:${message}`);
    }
  }

  private async withLegacyWorkspaceMutation<T>(scope: RepositoryScope, operation: () => Promise<T>): Promise<T> {
    if (this.env.UNIFIED_WORKSPACE_ENABLED === "true") return operation();
    if (!this.env.CONCURRENCY_DO) throw new Error("workspace_project_mutation_barrier_unavailable");
    const gateKey = `lock:${scope.spaceId}:${scope.projectId}:workspace-migration-barrier`;
    const gate = this.env.CONCURRENCY_DO.get(this.env.CONCURRENCY_DO.idFromName(gateKey));
    const holderId = `repository:${scope.projectId}:${crypto.randomUUID()}`.slice(0, 128);
    const acquired = await traced(gate).fetch(new Request("http://concurrency-do/locks/acquire", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: gateKey, holderId, ttlMs: 10 * 60_000 }) }));
    const lease = await acquired.json<{ acquired?: boolean; fencingToken?: number }>().catch((): { acquired?: boolean; fencingToken?: number } => ({}));
    if (!acquired.ok || !lease.acquired || !lease.fencingToken) throw new Error("workspace_project_mutation_barrier_busy");
    try {
      const status = await this.coordinatorRequest(scope, "/v1/migration/status");
      if (!status.ok) throw new Error("workspace_migration_status_unavailable");
      const value = await status.json() as { migration?: unknown; readPolicy?: { mode?: string } };
      if (value.migration) throw new Error("workspace_legacy_migration_barrier_active");
      if (value.readPolicy?.mode === "coordinator") throw new Error("workspace_coordinator_policy_active");
      return await operation();
    } finally {
      await traced(gate).fetch(new Request("http://concurrency-do/locks/release", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: gateKey, holderId, fencingToken: lease.fencingToken }) })).catch(() => undefined);
    }
  }

  private async coordinatorRequest(scope: RepositoryScope, path: string, body?: unknown): Promise<Response> {
    if (!this.env.WORKSPACE_COORDINATOR || !this.env.PLATFORM_SECRET) throw new Error("workspace_publication_requires_coordinator_binding");
    const resource = `${scope.spaceId}:${scope.projectId}`;
    const name = await getDOName("workspace", resource, scope.tenantId, this.env.PLATFORM_SECRET);
    const stub = this.env.WORKSPACE_COORDINATOR.get(this.env.WORKSPACE_COORDINATOR.idFromName(name));
    const headers = new Headers({
      "x-naelao-tenant-id": scope.tenantId,
      "x-naelao-internal-token": await mintInternalToken(this.env.PLATFORM_SECRET, scope.tenantId),
    });
    if (body !== undefined) headers.set("content-type", "application/json");
    return traced(stub).fetch(await upgradeInternalRequest(new Request(`https://workspace-coordinator${path}`, {
      method: body === undefined ? "GET" : "POST", headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), this.env.PLATFORM_SECRET));
  }

  private async workspacePolicyError(scope: RepositoryScope): Promise<Response | null> {
    if (!this.env.WORKSPACE_COORDINATOR || !this.env.PLATFORM_SECRET) return null;
    const response = await this.coordinatorRequest(scope, "/v1/read-policy");
    if (!response.ok) return jsonError(`Workspace read policy unavailable (${response.status})`, 503);
    const policy = await response.json() as { mode?: string };
    if (!policy.mode || !["legacy", "shadow", "coordinator"].includes(policy.mode)) return jsonError("Workspace read policy is invalid", 503);
    if (policy.mode === "coordinator" && this.env.UNIFIED_WORKSPACE_ENABLED !== "true") return jsonError("Workspace global kill switch is active", 423);
    return null;
  }

  private async verifyWorkspaceProjection(scope: RepositoryScope, branch: string, projection: Record<string, TreeEntry>): Promise<Record<string, unknown>> {
    if (this.env.UNIFIED_WORKSPACE_ENABLED !== "true" || this.env.WORKSPACE_DUAL_READ_ENABLED !== "true") return { enabled: false };
    const response = await this.coordinatorRequest(scope, `/v1/read?branch=${encodeURIComponent(branch)}`);
    if (!response.ok) throw new Error(`workspace_dual_read_failed:${response.status}`);
    const snapshot = await response.json() as { head?: { branch?: string; revision?: number }; entries?: Array<{ path: string; sha256: string; size: number }> };
    if (snapshot.head?.branch !== branch || !Number.isSafeInteger(snapshot.head.revision) || !Array.isArray(snapshot.entries)) throw new Error("workspace_dual_read_snapshot_invalid");
    const canonical = new Map(snapshot.entries.map(entry => [normalizePath(entry.path), entry]));
    const projected = new Map(Object.entries(projection).map(([path, entry]) => [normalizePath(path), entry]));
    const paths = [...new Set([...canonical.keys(), ...projected.keys()])].sort();
    const comparedPaths = paths.slice(0, GIT_DUAL_READ_MAX_FILES);
    const mismatches: Array<Record<string, unknown>> = [];
    for (const path of comparedPaths) {
      const manifest = canonical.get(path);
      const git = projected.get(path);
      const mismatchClass = !manifest ? "manifest_missing" : !git ? "projection_missing"
        : manifest.size !== git.size ? "size_mismatch" : manifest.sha256 !== git.hash ? "hash_mismatch" : null;
      if (mismatchClass) mismatches.push({ pathHash: await sha256(new TextEncoder().encode(path)), manifestHash: manifest?.sha256 ?? null,
        projectionHash: git?.hash ?? null, mismatchClass });
    }
    const mismatchClasses = [...new Set(mismatches.map(item => String(item.mismatchClass)))].sort();
    const result = { enabled: true, branch, revision: snapshot.head.revision, compared: comparedPaths.length,
      mismatchCount: mismatches.length, mismatchClasses, truncated: paths.length > comparedPaths.length,
      mismatches: mismatches.slice(0, GIT_DUAL_READ_MAX_MISMATCHES) };
    console.info("workspace_dual_read", { client: "repository-git-read", tenantId: scope.tenantId, spaceId: scope.spaceId,
      projectId: scope.projectId, branch, revision: snapshot.head.revision, compared: result.compared,
      mismatchCount: result.mismatchCount, mismatchClasses, truncated: result.truncated, mismatches: result.mismatches });
    return result;
  }

  /** Publish one Git commit's complete file delta as one fenced coordinator revision. */
  private async publishGitChanges(
    scope: RepositoryScope,
    branch: string,
    expectedHead: string | null,
    changes: Array<{ path: string; expectedHash: string | null; contentBase64: string | null }>,
    expectedWorkspaceHead?: { revision: number; manifestHash: string },
  ): Promise<number> {
    if (!this.env.WORKSPACE_COORDINATOR || !this.env.PLATFORM_SECRET) throw new Error("workspace_publication_requires_coordinator_binding");
    if (changes.length > 100) throw new Error("workspace_publication_limit_exceeded:too_many_files");
    let totalBytes = 0;
    for (const change of changes) {
      if (change.contentBase64 === null) continue;
      const padding = change.contentBase64.endsWith("==") ? 2 : change.contentBase64.endsWith("=") ? 1 : 0;
      const size = Math.max(0, Math.floor(change.contentBase64.length * 3 / 4) - padding);
      if (size > COORDINATOR_MAX_FILE_BYTES) throw new Error("workspace_publication_limit_exceeded:file_too_large");
      totalBytes += size;
      if (totalBytes > COORDINATOR_MAX_PUBLICATION_BYTES) throw new Error("workspace_publication_limit_exceeded:batch_too_large");
    }
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify({ scope, branch, expectedHead, changes })));
    const idempotencyKey = `repo-${[...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("")}`;
    const branchQuery = encodeURIComponent(branch);
    const receipt = await this.coordinatorRequest(scope, `/v1/receipt?branch=${branchQuery}&idempotencyKey=${encodeURIComponent(idempotencyKey)}`);
    if (receipt.ok) {
      const saved = await receipt.json() as { publication?: { revision?: number; status?: string } };
      if (!Number.isSafeInteger(saved.publication?.revision) || saved.publication?.status === "conflicted") throw new Error("workspace_publication_receipt_invalid");
      return Number(saved.publication!.revision);
    }
    if (receipt.status !== 404) throw new Error(`workspace_publication_receipt_unavailable:${receipt.status}`);
    const headResponse = await this.coordinatorRequest(scope, `/v1/head?branch=${branchQuery}`);
    if (!headResponse.ok) throw new Error(`workspace_publication_head_unavailable:${headResponse.status}`);
    const head = await headResponse.json() as { head?: { revision?: number; manifestHash?: string } };
    const revision = head.head?.revision;
    const manifestHash = head.head?.manifestHash;
    if (!Number.isSafeInteger(revision) || expectedWorkspaceHead && (typeof manifestHash !== "string" || !/^[a-f0-9]{64}$/.test(manifestHash))) {
      throw new Error("workspace_publication_head_invalid");
    }
    if (expectedWorkspaceHead && (revision !== expectedWorkspaceHead.revision || manifestHash !== expectedWorkspaceHead.manifestHash)) {
      throw new Error("workspace_publication_head_changed");
    }
    const runtimeId = `repository:${scope.projectId}`;
    const openedResponse = await this.coordinatorRequest(scope, "/v1/open", {
      scope: { ...scope, jurisdiction: this.env.DATA_JURISDICTION === "eu" ? "eu" : "global" }, branch,
      actorId: `repository:${scope.projectId}`, runtimeId, allocationGeneration: 1, mode: "checked_handoff",
    });
    if (!openedResponse.ok) throw new Error(`workspace_publication_open_failed:${openedResponse.status}`);
    const opened = await openedResponse.json() as { session?: { id?: string; fence?: number; allocationGeneration?: number }; head?: { revision?: number; manifestHash?: string } };
    const session = opened.session;
    if (typeof session?.id !== "string" || !Number.isSafeInteger(session.fence) || opened.head?.revision !== revision ||
        manifestHash !== undefined && opened.head?.manifestHash !== manifestHash || expectedWorkspaceHead &&
        (opened.head?.revision !== expectedWorkspaceHead.revision || opened.head?.manifestHash !== expectedWorkspaceHead.manifestHash)) {
      if (session?.id) await this.coordinatorRequest(scope, "/v1/close", { sessionId: session.id, runtimeId }).catch(() => undefined);
      throw new Error("workspace_publication_head_changed");
    }
    try {
      const stageId = idempotencyKey;
      const staged = await this.coordinatorRequest(scope, "/v1/stage", {
        sessionId: session.id, stageId, allocationGeneration: session.allocationGeneration ?? 1, fence: session.fence,
        changes: changes.map(change => ({ path: change.path, expectedHash: change.expectedHash, contentBase64: change.contentBase64 })),
      });
      if (!staged.ok) throw new Error(`workspace_publication_stage_failed:${staged.status}`);
      const checkpoint = await this.coordinatorRequest(scope, "/v1/checkpoint", {
        sessionId: session.id, stageId, runtimeId, baseRevision: revision,
        allocationGeneration: session.allocationGeneration ?? 1, fence: session.fence, idempotencyKey,
      });
      const result = await checkpoint.json() as { publication?: { revision?: number; status?: string }; error_code?: string };
      if (!checkpoint.ok || result.publication?.status === "conflicted" || !Number.isSafeInteger(result.publication?.revision)) {
        const code = result.error_code ?? `http_${checkpoint.status}`;
        throw new Error(`workspace_publication_conflict:${code}`);
      }
      return Number(result.publication!.revision);
    } finally {
      await this.coordinatorRequest(scope, "/v1/close", { sessionId: session.id, runtimeId }).catch(() => undefined);
    }
  }

  private async gitDelta(scope: RepositoryScope, before: Entries, after: Entries): Promise<Array<{ path: string; expectedHash: string | null; contentBase64: string | null }>> {
    const changes: Array<{ path: string; expectedHash: string | null; contentBase64: string | null }> = [];
    for (const path of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
      const prior = before[path], next = after[path];
      if (prior?.hash === next?.hash) continue;
      if (!next) {
        changes.push({ path, expectedHash: prior?.hash ?? null, contentBase64: null });
        continue;
      }
      const object = await this.readVerifiedObject(scope, next.oid);
      if (object.type !== "blob" || object.body.byteLength !== next.size || await sha256(object.body) !== next.hash) throw new Error("workspace_publication_blob_corrupt");
      let binary = "";
      for (let offset = 0; offset < object.body.length; offset += 0x8000) binary += String.fromCharCode(...object.body.subarray(offset, Math.min(offset + 0x8000, object.body.length)));
      changes.push({ path, expectedHash: prior?.hash ?? null, contentBase64: btoa(binary) });
    }
    return changes;
  }

  private async recoverWorkspacePublication(scope: RepositoryScope): Promise<void> {
    if (!await this.ctx.storage.get("workspace_publication")) return;
    try { await this.withLegacyWorkspaceMutation(scope, () => this.replayWorkspacePublication(scope)); }
    catch (error) { const message = error instanceof Error ? error.message : "Storage operation failed"; throw new Error(message.startsWith("workspace_publication_") ? message : `workspace_publication_interrupted:${message}`); }
  }

  private async replayWorkspacePublication(scope: RepositoryScope): Promise<void> {
    const pending = await this.ctx.storage.get<{ key: string; scope: RepositoryScope }>("workspace_publication");
    if (!pending) return;
    if (this.env.UNIFIED_WORKSPACE_ENABLED === "true") throw new Error("workspace_publication_requires_coordinator");
    if (JSON.stringify(pending.scope) !== JSON.stringify(scope) || !this.env.WORKSPACE_R2) throw new Error("workspace_publication_scope_conflict");
    const saved = await this.env.REPOSITORY_OBJECTS.get(pending.key);
    if (!saved) throw new Error("workspace_publication_journal_missing");
    const journal = JSON.parse(new TextDecoder().decode(await saved.arrayBuffer())) as {
      scope: RepositoryScope; state: RepoState; branch: string;
      changes: Array<{ path: string; expected: string | null; next: TreeEntry | null }>;
    };
    const root = `spaces/${scope.spaceId}/projects/${scope.projectId}/workspace/`;
    const prefix = journal.branch === "main" ? root : `${root}branches/${journal.branch}/`;
    for (const change of journal.changes) {
      const key = prefix + normalizePath(change.path);
      const head = await this.env.WORKSPACE_R2.head(key);
      const live = head && head.customMetadata?.deleted !== "true";
      const currentHash = live ? head.customMetadata?.sha256 ?? await sha256(new Uint8Array(await (await this.env.WORKSPACE_R2.get(key))!.arrayBuffer())) : null;
      const desiredHash = change.next?.hash ?? null;
      // A previous attempt already published this file. A fresh competing write is a conflict.
      if (currentHash === desiredHash) continue;
      if (currentHash !== change.expected) throw new Error(`workspace_publication_conflict:${change.path}`);
      const bytes = change.next ? (await this.readVerifiedObject(scope, change.next.oid)).body : new Uint8Array();
      if (change.next && (bytes.byteLength !== change.next.size || await sha256(bytes) !== change.next.hash)) throw new Error("workspace_publication_blob_corrupt");
      const result = await this.env.WORKSPACE_R2.put(key, bytes, {
        onlyIf: head ? { etagMatches: head.etag } : { etagDoesNotMatch: "*" },
        httpMetadata: { contentType: inferWorkspaceContentType(change.path) },
        customMetadata: { ...(change.next ? { sha256: change.next.hash } : {}), deleted: change.next ? "false" : "true" },
      });
      if (!result) throw new Error(`workspace_publication_conflict:${change.path}`);
    }
    await this.save(journal.state);
    await this.ctx.storage.delete("workspace_publication");
    await this.env.REPOSITORY_OBJECTS.delete(pending.key);
  }

  private resolve(
    state: RepoState,
    value: string | null | undefined
  ): string | null {
    if (!value) return null;
    const ref = value.replace(/^refs\/heads\//, "");
    return state.refs[ref] !== undefined
      ? state.refs[ref]!
      : state.commits[value]
        ? value
        : null;
  }

  private ancestors(
    state: RepoState,
    start: string | null
  ): Map<string, number> {
    const out = new Map<string, number>();
    const queue: Array<[string, number]> = start ? [[start, 0]] : [];
    while (queue.length) {
      const [oid, distance] = queue.shift()!;
      if (out.has(oid)) continue;
      out.set(oid, distance);
      const commit = state.commits[oid];
      for (const parent of commit?.parents ??
        (commit?.parent ? [commit.parent] : []))
        queue.push([parent, distance + 1]);
    }
    return out;
  }

  private async blobText(
    scope: RepositoryScope,
    entry: TreeEntry | undefined
  ): Promise<string> {
    if (!entry) return "";
    const object = await this.readVerifiedObject(scope, entry.oid);
    if (object.type !== "blob" || object.body.byteLength !== entry.size || await sha256(object.body) !== entry.hash) {
      throw new Error(`Blob integrity check failed: ${entry.oid}`);
    }
    return new TextDecoder().decode(object.body);
  }

  /** Viewport hint only: every kind is persisted as the original raw blob bytes. */
  private deliverableKind(path: string): "spreadsheet" | "document" | "code" | "generic" {
    const extension = path.slice(path.lastIndexOf(".")).toLowerCase();
    if (extension === ".csv" || extension === ".xlsx" || extension === ".xls") return "spreadsheet";
    if (extension === ".docx" || extension === ".doc" || extension === ".md" || extension === ".txt") return "document";
    if (/^(?:src\/|.*\.(?:[cm]?[jt]sx?|py|rs|go|java|css|html|json|ya?ml)$)/i.test(path)) return "code";
    return "generic";
  }

  /** RFC-4180-compatible row parser used for human-readable CSV cell deltas. */
  private csvRows(value: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [], field = "", quoted = false;
    for (let index = 0; index < value.length; index++) {
      const character = value[index]!;
      if (quoted && character === '"' && value[index + 1] === '"') { field += '"'; index++; }
      else if (character === '"') quoted = !quoted;
      else if (!quoted && character === ",") { row.push(field); field = ""; }
      else if (!quoted && (character === "\n" || character === "\r")) {
        if (character === "\r" && value[index + 1] === "\n") index++;
        row.push(field); rows.push(row); row = []; field = "";
      } else field += character;
    }
    if (field || row.length) { row.push(field); rows.push(row); }
    return rows;
  }

  private spreadsheetCellDeltas(before: string, after: string) {
    const a = this.csvRows(before), b = this.csvRows(after);
    const changes: Array<{ cell: string; before: string | null; after: string | null }> = [];
    const columnName = (column: number) => {
      let name = "";
      for (let value = column + 1; value; value = Math.floor((value - 1) / 26)) name = String.fromCharCode(65 + ((value - 1) % 26)) + name;
      return name;
    };
    for (let row = 0; row < Math.max(a.length, b.length); row++) {
      for (let column = 0; column < Math.max(a[row]?.length ?? 0, b[row]?.length ?? 0); column++) {
        const oldValue = a[row]?.[column] ?? null, newValue = b[row]?.[column] ?? null;
        if (oldValue !== newValue) changes.push({ cell: `${columnName(column)}${row + 1}`, before: oldValue, after: newValue });
      }
    }
    return changes;
  }

  private async changedFiles(scope: RepositoryScope, a: Entries, b: Entries) {
    const paths = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    return Promise.all(
      paths
        .filter((path) => a[path]?.oid !== b[path]?.oid)
        .map(async (path) => {
          const before = await this.blobText(scope, a[path]);
          const after = await this.blobText(scope, b[path]);
          const beforeLines = before ? before.split("\n") : [];
          const afterLines = after ? after.split("\n") : [];
          const additions = afterLines.filter(
            (line) => !beforeLines.includes(line)
          ).length;
          const deletions = beforeLines.filter(
            (line) => !afterLines.includes(line)
          ).length;
          const patch = [
            `--- a/${path}`,
            `+++ b/${path}`,
            `@@ -1,${beforeLines.length} +1,${afterLines.length} @@`,
            ...beforeLines.map((line) => `-${line}`),
            ...afterLines.map((line) => `+${line}`),
          ].join("\n");
          const kind = this.deliverableKind(path);
          const extension = path.slice(path.lastIndexOf(".")).toLowerCase();
          const presentation = kind === "spreadsheet"
            ? {
                kind,
                // CSV is intrinsically cell-addressable. XLS/XLSX remains losslessly
                // versioned and is deliberately identified as a workbook so the shell can
                // render its binary workbook delta with its SheetJS viewport.
                cellDeltas: extension === ".csv" ? this.spreadsheetCellDeltas(before, after) : [],
                binaryWorkbook: extension !== ".csv",
              }
            : kind === "document"
              ? { kind, redline: patch, binaryDocument: extension === ".doc" || extension === ".docx" }
              : { kind, patch };
          return {
            path,
            status: !a[path] ? "added" : !b[path] ? "deleted" : "modified",
            additions,
            deletions,
            patch,
            presentation,
            before: a[path]?.oid,
            after: b[path]?.oid,
          };
        })
    );
  }

  async fetch(request: Request): Promise<Response> {
    if (request.body && request.method !== "GET" && request.method !== "HEAD") {
      try {
        const path = new URL(request.url).pathname;
        const bodyLimit = path === "/commit" || path === "/reconcile" ? 48 * 1024 * 1024 : 16 * 1024 * 1024;
        request = new Request(request, { body: await readBoundedRequestBytes(request, bodyLimit) });
      } catch (error) {
        if (error instanceof RequestBodyTooLargeError)
          return Response.json({ error_code: "request_body_too_large" }, { status: 413 });
        return Response.json({ error_code: "invalid_request_body" }, { status: 400 });
      }
    }
    // Keep the state read, expected-hash comparison, immutable object write and ref/state update
    // inside one Durable Object input gate. This is the SQLite equivalent of an atomic CAS.
    return typeof this.ctx.blockConcurrencyWhile === "function"
      ? this.ctx.blockConcurrencyWhile(() => this.handle(request))
      : this.handle(request);
  }

  private async handle(request: Request, projectionOnly = false): Promise<Response> {
    try {
      const scope = this.scope(request);
      const policyError = await this.workspacePolicyError(scope);
      if (policyError) return policyError;
      await this.recoverWorkspacePublication(scope);
      const url = new URL(request.url);
      let op = url.pathname.replace(/^\/+/, "");
      // Stable binding names used by SDK callers; the compact HTTP names remain backwards compatible.
      op =
        (
          {
            createRepo: "init",
            getRepo: "head",
            getCommit: "commit-object",
            getTree: "tree",
            compare: "compare",
            forkForPrivateScratchpad: "branch",
            createTaskBranch: "branch",
            createRaceBranch: "branch",
            fastForwardRace: "merge",
            "git.reset_hard": "rollback",
            rollbackToTurn: "rollback",
            getBlame: "blame",
            generatePullRequestDiff: "pull-request-diff",
            submitPullRequest: "submit-pull-request",
            mergePullRequest: "merge-pull-request",
            getDivergenceStatus: "divergence",
            reconcileUpstream: "reconcile-upstream",
          } as Record<string, string>
        )[op] ?? op;
      const state = await this.state();
      let body =
        request.method === "GET"
          ? {}
          : await request.json<Record<string, unknown>>().catch(() => ({}));
      if (op === "init" && request.method === "POST") {
        if (!state.initialized) {
          state.initialized = true;
          state.refs.main = null;
          state.worktrees.main = {};
          await this.save(state);
        }
        return Response.json({
          initialized: true,
          branch: state.head,
          commit_id: state.refs[state.head],
        });
      }
      if (!state.initialized)
        return jsonError("Repository not initialized", 409);
      if (op === "accumulate-workspace" && request.method === "POST") {
        const name = String(body.branch ?? "").replace(/^refs\/heads\//, "");
        if (!/^task\/[A-Za-z0-9._-]+\/accumulator$/.test(name)) return jsonError("Invalid accumulator branch");
        if (!(name in state.refs)) {
          const from = this.resolve(state, String(body.from ?? state.head));
          state.refs[name] = from;
          state.worktrees[name] = from ? structuredClone(state.commits[from]!.entries) : {};
        }
        body = { ...body, branch: name, changes: Array.isArray(body.files) ? body.files : [], message: String(body.message ?? `Accumulate ${body.chunk_id ?? "workspace changes"}`) };
        op = "commit";
      }
      const branch = String(
        body.branch ?? url.searchParams.get("branch") ?? state.head
      );
      if (!(branch in state.refs)) return jsonError("Branch not found", 404);

      if (op === "reconcile" && request.method === "POST") {
        const unified = this.env.UNIFIED_WORKSPACE_ENABLED === "true";
        if (unified && (!this.env.WORKSPACE_COORDINATOR || !this.env.PLATFORM_SECRET)) return jsonError("workspace_publication_requires_coordinator_binding", 503);
        if (!unified && !this.env.WORKSPACE_R2) return jsonError("Workspace reconciliation storage is not bound", 503);
        const workspaceRoot = `spaces/${scope.spaceId}/projects/${scope.projectId}/workspace/`;
        const prefix = branch === "main" ? workspaceRoot : `${workspaceRoot}branches/${branch.replaceAll("\\", "/")}/`;
        // Phase 1 reads no content: it learns which files exist and which can have changed.
        const present = new Set<string>();
        const changed: Array<{ path: string; size: number; etag: string; key: string; sha256?: string }> = [];
        const worktree = state.worktrees[branch]!;
        const etagKey = `projection_etags:${branch}`;
        const knownEtags = unified ? {} : (await this.ctx.storage.get<Record<string, [string, string]>>(etagKey)) ?? {};
        const etags: Record<string, [string, string]> = {};
        let snapshotRevision: number | undefined;
        let skipped = 0;
        const overLimit = () => jsonError(`Workspace reconciliation exceeds its ${RECONCILE_MAX_CHANGED_FILES}-changed-file or ${RECONCILE_MAX_LISTED_FILES}-file limit`, 413);
        if (unified) {
          if (!this.env.WORKSPACE_R2) return jsonError("Workspace content storage is not bound", 503);
          const response = await this.coordinatorRequest(scope, `/v1/read?branch=${encodeURIComponent(branch)}`);
          if (!response.ok) return jsonError(`Workspace manifest read failed (${response.status})`, response.status);
          const snapshot = await response.json() as { head?: { revision?: number }; entries?: Array<{ path: string; sha256: string; size: number; objectKey: string }> };
          if (!Number.isSafeInteger(snapshot.head?.revision) || !Array.isArray(snapshot.entries)) return jsonError("Workspace manifest snapshot is invalid", 503);
          snapshotRevision = snapshot.head!.revision;
          const contentPrefix = `workspace-v1/${scope.tenantId}/${scope.spaceId}/${scope.projectId}/${this.env.DATA_JURISDICTION === "eu" ? "eu" : "global"}/content/`;
          if (snapshot.entries.length > RECONCILE_MAX_LISTED_FILES) return overLimit();
          for (const entry of snapshot.entries) {
            const path = normalizePath(entry.path);
            present.add(path);
            if (worktree[path]?.hash === entry.sha256) continue;
            if (!entry.objectKey.startsWith(contentPrefix)) return jsonError("Workspace manifest object scope mismatch", 403);
            changed.push({ path, size: entry.size, etag: `revision:${snapshotRevision}`, key: entry.objectKey, sha256: entry.sha256 });
          }
        } else {
          let cursor: string | undefined;
          do {
            const page = await this.env.WORKSPACE_R2!.list(cursor ? { prefix, cursor } : { prefix });
            for (const item of page.objects) {
              if (item.key.slice(prefix.length).startsWith("branches/")) continue;
              if (item.customMetadata?.deleted === "true" || item.key.endsWith("/.keep")) continue;
              const path = normalizePath(item.key.slice(prefix.length));
              present.add(path);
              if (present.size > RECONCILE_MAX_LISTED_FILES) return overLimit();
              const known = knownEtags[path];
              if (known && item.etag && known[0] === item.etag && worktree[path]?.hash === known[1]) {
                etags[path] = known;
                continue;
              }
              // Larger than one commit can carry: left as it was in the projection rather than failing the run.
              if (item.size > RECONCILE_MAX_BYTES) { skipped++; continue; }
              changed.push({ path, size: item.size, etag: item.etag, key: item.key });
            }
            cursor = page.truncated ? page.cursor : undefined;
          } while (cursor);
        }
        if (changed.length > RECONCILE_MAX_CHANGED_FILES) return overLimit();
        // A unified commit publishes back to the coordinator, which moves its revision, so it stays one commit.
        if (unified) {
          const maximumBytes = Math.min(RECONCILE_MAX_BYTES, COORDINATOR_MAX_PUBLICATION_BYTES);
          if (changed.reduce((total, file) => total + file.size, 0) > maximumBytes)
            return jsonError(`Workspace reconciliation exceeds its ${maximumBytes}-byte limit on changed content`, 413);
        }
        const deletions: Array<Record<string, unknown>> = Object.entries(worktree).filter(([path]) => !present.has(path))
          .map(([path, prior]) => ({ path, deleted: true, expected_hash: prior.hash }));

        // Phase 2 reads the changed files and commits them a batch at a time, so memory stays bounded.
        let batch: Array<{ path: string; etag: string; hash: string; bytes: Uint8Array }> = [];
        let batchBytes = 0;
        let committedCount = 0;
        let commitId: string | null = state.refs[branch] ?? null;
        const flush = async (): Promise<Response | null> => {
          if (!batch.length && !deletions.length) return null;
          // Refuse a snapshot that changed while it was being read. The caller can retry and the
          // next pass will replay the latest canonical R2 state into the Git projection.
          if (unified) {
            const currentResponse = await this.coordinatorRequest(scope, `/v1/head?branch=${encodeURIComponent(branch)}`);
            if (!currentResponse.ok) return jsonError(`Workspace head check failed (${currentResponse.status})`, currentResponse.status);
            const current = await currentResponse.json() as { head?: { revision?: number } };
            if (current.head?.revision !== snapshotRevision) return jsonError("Workspace changed during reconciliation; retry", 409);
          } else {
            for (const file of batch) {
              const head = await this.env.WORKSPACE_R2!.head(`${prefix}${file.path}`);
              if (head?.etag !== file.etag) return jsonError("Workspace changed during reconciliation; retry", 409);
            }
          }
          const latest = await this.state();
          const changes = [...deletions.splice(0), ...batch.map((file) => {
            let binary = "";
            for (let offset = 0; offset < file.bytes.length; offset += 0x8000)
              binary += String.fromCharCode(...file.bytes.subarray(offset, Math.min(offset + 0x8000, file.bytes.length)));
            return { path: file.path, content_base64: btoa(binary), expected_hash: latest.worktrees[branch]![file.path]?.hash ?? null };
          })];
          batch = [];
          batchBytes = 0;
          const committed = await this.handle(new Request("http://repository/commit", {
            method: "POST",
            headers: { "content-type": "application/json", "x-repository-scope": JSON.stringify(scope) },
            body: JSON.stringify({ branch, expected_head: latest.refs[branch] ?? null, changes, message: "Reconcile workspace projection", metadata: body.metadata }),
          }), unified);
          if (!committed.ok) return committed;
          commitId = (await committed.json<{ commit_id: string }>()).commit_id;
          committedCount += changes.length;
          return null;
        };
        for (const file of changed) {
          if (batch.length && (batch.length >= RECONCILE_BATCH_FILES || batchBytes + file.size > RECONCILE_BATCH_BYTES) && !unified) {
            const failed = await flush();
            if (failed) return failed;
          }
          const object = await this.env.WORKSPACE_R2!.get(file.key);
          if (!object) {
            if (unified) return jsonError("Workspace manifest content unavailable", 503);
            continue;
          }
          const bytes = new Uint8Array(await object.arrayBuffer());
          const hash = await sha256(bytes);
          if (file.sha256 !== undefined && (bytes.byteLength !== file.size || hash !== file.sha256))
            return jsonError("Workspace manifest content integrity check failed", 503);
          let etag = file.etag;
          if (!unified) {
            // The tag of the bytes just read; it is remembered only when the read itself reported it.
            const readTag = (object as { etag?: string }).etag;
            const current = readTag ?? (await this.env.WORKSPACE_R2!.head(file.key))?.etag;
            if (current === undefined) continue;
            etag = current;
            if (readTag) etags[file.path] = [readTag, hash];
          }
          if (worktree[file.path]?.hash === hash) continue;
          batch.push({ path: file.path, etag, hash, bytes });
          batchBytes += bytes.byteLength;
        }
        const failed = await flush();
        if (failed) return failed;
        if (!unified) await this.ctx.storage.put(etagKey, etags);
        if (skipped) console.log(JSON.stringify({ event: "workspace_reconcile_skipped_large_files", tenant_id: scope.tenantId, count: skipped }));
        return Response.json({ reconciled: true, changed: committedCount, commit_id: commitId, ...(skipped ? { skipped } : {}),
          ...(snapshotRevision === undefined ? {} : { workspace_branch: branch, workspace_revision: snapshotRevision }) }, { status: 200 });
      }

      if (op === "verify-workspace" && request.method === "GET") {
        if (this.env.UNIFIED_WORKSPACE_ENABLED !== "true" || this.env.WORKSPACE_DUAL_READ_ENABLED !== "true") return jsonError("Workspace dual-read verification is disabled", 409);
        const entries = state.worktrees[branch];
        if (!entries) return jsonError("Branch not found", 404);
        const verification = await this.verifyWorkspaceProjection(scope, branch, entries);
        return Response.json({ verified: verification.mismatchCount === 0 && verification.truncated === false, workspace_dual_read: verification });
      }

      if (op === "tree" && request.method === "GET") {
        const at = url.searchParams.get("at");
        const entries = at
          ? state.commits[at]?.entries
          : state.worktrees[branch];
        if (!entries) return jsonError("Commit not found", 404);
        const prefix = (url.searchParams.get("path") ?? "").replace(
          /^\/+|\/+$/g,
          ""
        );
        const data = Object.values(entries).filter(
          (entry) =>
            !prefix ||
            entry.path === prefix ||
            entry.path.startsWith(`${prefix}/`)
        );
        const dualRead = at ? undefined : await this.verifyWorkspaceProjection(scope, branch, entries);
        return Response.json({ data, commit_id: at ?? state.refs[branch], ...(dualRead?.enabled ? { workspace_dual_read: dualRead } : {}) });
      }
      if (op === "file" && request.method === "GET") {
        const path = normalizePath(url.searchParams.get("path") ?? "");
        const at = url.searchParams.get("at");
        const entry = (
          at ? state.commits[at]?.entries : state.worktrees[branch]
        )?.[path];
        if (!entry) return jsonError("File not found", 404);
        const object = await this.readVerifiedObject(scope, entry.oid);
        if (object.type !== "blob" || object.body.byteLength !== entry.size || await sha256(object.body) !== entry.hash) return jsonError("Blob integrity check failed", 500);
        const dualRead = at ? undefined : await this.verifyWorkspaceProjection(scope, branch, state.worktrees[branch]!);
        return new Response(object.body, {
          headers: {
            "content-type": inferWorkspaceContentType(entry.path),
            "x-git-oid": entry.oid,
            ...(dualRead?.enabled ? { "x-workspace-branch": branch, "x-workspace-revision": String(dualRead.revision), "x-workspace-dual-read-mismatches": String(dualRead.mismatchCount) } : {}),
          },
        });
      }
      if (op.startsWith("object/") && request.method === "GET") {
        const oid = op.slice("object/".length);
        if (!/^[a-f0-9]{40}$/.test(oid)) return jsonError("Invalid object id");
        const at = url.searchParams.get("at");
        const entries = at
          ? state.commits[at]?.entries
          : state.worktrees[branch];
        if (!entries) return jsonError("Commit not found", 404);
        if (!Object.values(entries).some((entry) => entry.oid === oid))
          return jsonError("Object not found", 404);
        const object = await this.readVerifiedObject(scope, oid);
        const entry = Object.values(entries).find((candidate) => candidate.oid === oid);
        if (object.type !== "blob" || !entry || object.body.byteLength !== entry.size || await sha256(object.body) !== entry.hash) return jsonError("Blob integrity check failed", 500);
        return new Response(object.body, {
          headers: {
            "content-type": inferWorkspaceContentType(entry.path),
            "x-git-oid": oid,
          },
        });
      }
      if (op === "write" && request.method === "PUT") {
        const path = normalizePath(String(body.path ?? ""));
        if (!Object.prototype.hasOwnProperty.call(body, "expected_hash") || (body.expected_hash !== null && typeof body.expected_hash !== "string"))
          return jsonError("expected_hash is required (string or null for create)");
        const bytes =
          typeof body.content_base64 === "string"
            ? Uint8Array.from(atob(body.content_base64), (char) =>
                char.charCodeAt(0)
              )
            : new TextEncoder().encode(String(body.content ?? ""));
        const current = state.worktrees[branch]![path];
        if ((current?.hash ?? null) !== body.expected_hash) {
          return jsonError(`✖ Conflict Error: '${path}' was modified concurrently. Re-read before applying patch.`, 409);
        }
        const blob = await encodeGitObject("blob", bytes);
        const hash = await sha256(bytes);
        await this.putObject(scope, blob.oid, blob.bytes);
        state.worktrees[branch]![path] = {
          path,
          oid: blob.oid,
          size: bytes.byteLength,
          hash,
        };
        await this.save(state);
        return Response.json({ path, oid: blob.oid, hash, size: bytes.byteLength });
      }
      if (op === "file" && request.method === "DELETE") {
        const path = normalizePath(String(body.path ?? ""));
        if (!Object.prototype.hasOwnProperty.call(body, "expected_hash") || (body.expected_hash !== null && typeof body.expected_hash !== "string"))
          return jsonError("expected_hash is required (string or null)");
        const current = state.worktrees[branch]![path];
        if ((current?.hash ?? null) !== body.expected_hash) return jsonError(`✖ Conflict Error: '${path}' was modified concurrently. Re-read before deleting.`, 409);
        if (!current) return jsonError("File not found", 404);
        delete state.worktrees[branch]![path];
        await this.save(state);
        return Response.json({ deleted: true, path });
      }
      if (op === "commit" && request.method === "POST") {
        if (body.oid !== undefined) {
          const record = state.commits[String(body.oid)];
          return record
            ? Response.json(record)
            : jsonError("Commit not found", 404);
        }
        if (!Object.prototype.hasOwnProperty.call(body, "expected_head") || (body.expected_head !== null && typeof body.expected_head !== "string"))
          return jsonError("expected_head is required (commit ID or null)");
        const expected = body.expected_head;
        if (expected !== (state.refs[branch] ?? null))
          return jsonError("Head changed", 409);
        const metadata = validateMetadata(body.metadata);
        const changes = Array.isArray(body.changes)
          ? (body.changes as Array<Record<string, unknown>>)
          : [];
        const coordinatorChanges: Array<{ path: string; expectedHash: string | null; contentBase64: string | null }> = [];
        // Validate the whole change set before publishing any file mutation. The DO input gate
        // serializes this head/hash precondition with the eventual ref save.
        for (const change of changes) {
          const path = normalizePath(String(change.path ?? ""));
          if (!Object.prototype.hasOwnProperty.call(change, "expected_hash") || (change.expected_hash !== null && typeof change.expected_hash !== "string"))
            return jsonError(`expected_hash is required for ${path}`);
          const current = state.worktrees[branch]![path];
          if ((current?.hash ?? null) !== change.expected_hash)
            return jsonError(`✖ Conflict Error: '${path}' was modified concurrently. Re-read before applying patch.`, 409);
        }
        for (const change of changes) {
          const path = normalizePath(String(change.path ?? ""));
          if (path.split("/").includes("node_modules"))
            return jsonError("node_modules cannot be synchronized");
          if (change.deleted === true) {
            delete state.worktrees[branch]![path];
            coordinatorChanges.push({ path, expectedHash: change.expected_hash as string | null, contentBase64: null });
            continue;
          }
          if (typeof change.content_base64 !== "string")
            return jsonError(`content_base64 is required for ${path}`);
          const bytes = Uint8Array.from(
            atob(change.content_base64),
            (character) => character.charCodeAt(0)
          );
          const contentSha256 = [
            ...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
          ]
            .map((byte) => byte.toString(16).padStart(2, "0"))
            .join("");
          const current = state.worktrees[branch]![path];
          if (change.expected_hash !== undefined && (current?.hash ?? null) !== change.expected_hash)
            return jsonError(`✖ Conflict Error: '${path}' was modified concurrently. Re-read before applying patch.`, 409);
          if (change.oid !== undefined && change.oid !== contentSha256)
            return jsonError(`Content SHA-256 mismatch for ${path}`, 409);
          const blob = await encodeGitObject("blob", bytes);
          await this.putObject(scope, blob.oid, blob.bytes);
          state.worktrees[branch]![path] = {
            path,
            oid: blob.oid,
            size: bytes.byteLength,
            hash: contentSha256,
          };
          coordinatorChanges.push({ path, expectedHash: change.expected_hash as string | null, contentBase64: change.content_base64 });
        }
        // Defense in depth for worktrees created before namespace validation was introduced.
        // Agent machinery can never be serialized into a user-visible Git tree.
        for (const path of Object.keys(state.worktrees[branch]!)) {
          if (path === ".avos" || path.startsWith(".avos/"))
            delete state.worktrees[branch]![path];
        }
        const hierarchy = await encodeTreeHierarchy(state.worktrees[branch]!);
        const tree = hierarchy.root;
        await Promise.all(
          hierarchy.objects.map((object) =>
            this.putObject(scope, object.oid, object.bytes)
          )
        );
        const timestamp = new Date().toISOString();
        const message = String(body.message ?? metadata.rationale).slice(
          0,
          10_000
        );
        const parent = state.refs[branch] ?? undefined;
        const encoded = await encodeGitObject(
          "commit",
          commitBody(tree.oid, parent, message, metadata, timestamp)
        );
        await this.putObject(scope, encoded.oid, encoded.bytes);
        state.commits[encoded.oid] = {
          oid: encoded.oid,
          tree: tree.oid,
          ...(parent ? { parent } : {}),
          ...(parent ? { parents: [parent] } : {}),
          message,
          metadata,
          createdAt: timestamp,
          entries: structuredClone(state.worktrees[branch]!),
        };
        state.refs[branch] = encoded.oid;
        let workspaceRevision: number | undefined;
        if (this.env.UNIFIED_WORKSPACE_ENABLED === "true" && !projectionOnly && coordinatorChanges.length) {
          try {
            workspaceRevision = await this.publishGitChanges(scope, branch, expected, coordinatorChanges);
          } catch (error) {
            const message = error instanceof Error ? error.message : "workspace_publication_failed";
            if (message.startsWith("workspace_publication_conflict:")) return jsonError(message, 409);
            throw error;
          }
        }
        await this.save(state);
        return Response.json(
          { commit_id: encoded.oid, tree_id: tree.oid, parent, metadata, ...(workspaceRevision === undefined ? {} : { workspace_revision: workspaceRevision, workspace_branch: branch }) },
          { status: 201 }
        );
      }
      if (op === "commit-object" && request.method === "GET") {
        const oid = this.resolve(
          state,
          url.searchParams.get("oid") ?? url.searchParams.get("at")
        );
        return oid && state.commits[oid]
          ? Response.json(state.commits[oid])
          : jsonError("Commit not found", 404);
      }
      if (op === "tag" && request.method === "POST") {
        const name = String(body.name ?? "");
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name))
          return jsonError("Invalid tag name");
        const target = this.resolve(
          state,
          String(body.target ?? state.refs[branch] ?? "")
        );
        if (!target) return jsonError("Commit not found", 404);
        state.tags ??= {};
        if (state.tags[name]) return jsonError("Tag exists", 409);
        const tag = await encodeGitObject(
          "tag",
          new TextEncoder().encode(
            `object ${target}\ntype commit\ntag ${name}\ntagger Naelao Agent <agent@naelao.ai> ${Math.floor(Date.now() / 1000)} +0000\n\n${String(body.message ?? name)}\n`
          )
        );
        await this.putObject(scope, tag.oid, tag.bytes);
        state.tags[name] = { oid: tag.oid, target };
        await this.save(state);
        return Response.json(
          { ref: `refs/tags/${name}`, oid: tag.oid, target },
          { status: 201 }
        );
      }
      if (op === "branch" && request.method === "POST") {
        const name = String(body.name ?? "");
        if (
          !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(name) ||
          name.includes("..")
        )
          return jsonError("Invalid branch name");
        if (name in state.refs) return jsonError("Branch exists", 409);
        const fromValue = String(body.from ?? state.refs[branch] ?? "");
        const from = this.resolve(state, fromValue) ?? "";
        if (from && !state.commits[from])
          return jsonError("Commit not found", 404);
        let workspaceRevision: number | undefined;
        if (this.env.UNIFIED_WORKSPACE_ENABLED === "true") {
          const sourceBranch = fromValue in state.refs ? fromValue : Object.keys(state.refs).find(ref => state.refs[ref] === from && from !== "") ?? (!body.from ? state.head : undefined);
          if (!sourceBranch) return jsonError("workspace_branch_source_required", 409);
          const created = await this.coordinatorRequest(scope, "/v1/branch", {
            scope: { ...scope, jurisdiction: this.env.DATA_JURISDICTION === "eu" ? "eu" : "global" },
            sourceBranch, branch: name,
          });
          if (!created.ok) return jsonError(`workspace_branch_seed_failed:${created.status}`, created.status);
          const payload = await created.json() as { branch?: { revision?: number }; created?: boolean };
          if (!Number.isSafeInteger(payload.branch?.revision)) return jsonError("workspace_branch_seed_unconfirmed", 503);
          workspaceRevision = payload.branch!.revision;
        }
        state.refs[name] = from || null;
        state.worktrees[name] = from
          ? structuredClone(state.commits[from]!.entries)
          : {};
        if (body.temporary === true) state.temporary.push(name);
        if (this.env.UNIFIED_WORKSPACE_ENABLED === "true") await this.save(state);
        else await this.publishWorkspaceState(scope, state, name, {});
        return Response.json(
          { branch: name, commit_id: state.refs[name], copy_on_write: true, ...(workspaceRevision === undefined ? {} : { workspace_revision: workspaceRevision, workspace_branch: name }) },
          { status: 201 }
        );
      }
      if (op === "pull-request-diff" && request.method === "GET") {
        const baseName = (url.searchParams.get("baseBranch") ?? "main").replace(/^refs\/heads\//, "");
        const forkName = (url.searchParams.get("forkBranch") ?? "").replace(/^refs\/heads\//, "");
        const base = state.refs[baseName];
        const head = state.refs[forkName];
        if (!base || !head) return jsonError("Reference not found", 404);
        const files = await this.changedFiles(scope, state.commits[base]!.entries, state.commits[head]!.entries);
        return Response.json({
          baseBranch: baseName, forkBranch: forkName, baseCommit: base, headCommit: head,
          additions: files.reduce((sum, file) => sum + file.additions, 0),
          deletions: files.reduce((sum, file) => sum + file.deletions, 0), files,
        });
      }
      if (op === "submit-pull-request" && request.method === "POST") {
        const baseName = String(body.baseBranch ?? "main").replace(/^refs\/heads\//, "");
        const forkName = String(body.forkBranch ?? branch).replace(/^refs\/heads\//, "");
        const base = state.refs[baseName], head = state.refs[forkName];
        if (!base || !head) return jsonError("Reference not found", 404);
        const files = await this.changedFiles(scope, state.commits[base]!.entries, state.commits[head]!.entries);
        const card = {
          type: "inline_pull_request", id: typeof body.card_id === "string" ? body.card_id : crypto.randomUUID(), title: String(body.title ?? `Merge ${forkName} into ${baseName}`),
          author: String(body.author ?? "agent"), reasoning: String(body.reasoning ?? ""), baseBranch: baseName,
          forkBranch: forkName, baseCommit: base, headCommit: head, files,
          additions: files.reduce((sum, file) => sum + file.additions, 0),
          deletions: files.reduce((sum, file) => sum + file.deletions, 0),
          actions: ["accept_and_merge", "request_revisions", "reject"], createdAt: new Date().toISOString(),
        };
        return Response.json({ card, event: { type: "workspace.pull_request", tier: "tier_1_team", payload: card } }, { status: 201 });
      }
      if (op === "divergence" && request.method === "GET") {
        const baseName = url.searchParams.get("baseRef") ?? "main";
        const currentName = url.searchParams.get("currentRef") ?? branch;
        const upstreamHead = this.resolve(state, baseName), current = this.resolve(state, currentName);
        if (!upstreamHead || !current) return jsonError("Reference not found", 404);
        const currentAncestors = this.ancestors(state, current);
        const commitsBehind = [...this.ancestors(state, upstreamHead).keys()].filter((oid) => !currentAncestors.has(oid)).length;
        const common = [...this.ancestors(state, upstreamHead).keys()].find((oid) => currentAncestors.has(oid)) ?? current;
        return Response.json({ commitsBehind, baseCommit: common, upstreamHead });
      }
      if (op === "reconcile-upstream" && request.method === "POST") {
        const targetName = String(body.targetBranch ?? branch).replace(/^refs\/heads\//, "");
        const upstreamName = String(body.upstreamBranch ?? "main").replace(/^refs\/heads\//, "");
        const target = state.refs[targetName], upstream = state.refs[upstreamName];
        if (!target || !upstream) return jsonError("Reference not found", 404);
        const targetAncestors = this.ancestors(state, target);
        const commitsBehind = [...this.ancestors(state, upstream).keys()].filter((oid) => !targetAncestors.has(oid)).length;
        if (!commitsBehind) return Response.json({ status: "UP_TO_DATE", commitsBehind: 0, baseCommit: upstream, upstreamHead: upstream, overlappingFiles: [] });
        const common = [...this.ancestors(state, upstream).keys()].find((oid) => targetAncestors.has(oid));
        if (!common) return jsonError("No merge base", 409);
        const baseEntries = state.commits[common]!.entries;
        const upstreamEntries = state.commits[upstream]!.entries;
        const targetEntries = state.commits[target]!.entries;
        const upstreamFiles = (await this.changedFiles(scope, baseEntries, upstreamEntries)).map((f) => f.path);
        const localFiles = (await this.changedFiles(scope, baseEntries, targetEntries)).map((f) => f.path);
        const overlappingFiles = localFiles.filter((path) => upstreamFiles.includes(path));
        if (overlappingFiles.length) {
          const threeWayDiff = await this.changedFiles(scope, upstreamEntries, targetEntries);
          return Response.json({ status: "REVIEW_REQUIRED", commitsBehind, baseCommit: common, upstreamHead: upstream, overlappingFiles, upstreamFiles, threeWayDiff });
        }
        const rebased: Entries = structuredClone(upstreamEntries);
        for (const path of localFiles) targetEntries[path] ? rebased[path] = targetEntries[path]! : delete rebased[path];
        const hierarchy = await encodeTreeHierarchy(rebased);
        await Promise.all(hierarchy.objects.map((object) => this.putObject(scope, object.oid, object.bytes)));
        const createdAt = new Date().toISOString();
        const metadata = validateMetadata(body.metadata ?? {
          agent_role: "system", user_goal: "Reconcile upstream", task_id: "auto-rebase",
          rationale: `Rebase ${targetName} onto ${upstreamName}`, thread_id: "system", tool_turn_id: crypto.randomUUID(),
        });
        const encoded = await encodeGitObject("commit", commitBody(hierarchy.root.oid, upstream, `Rebase ${targetName} onto ${upstreamName}`, metadata, createdAt));
        await this.putObject(scope, encoded.oid, encoded.bytes);
        state.commits[encoded.oid] = { oid: encoded.oid, tree: hierarchy.root.oid, parent: upstream, parents: [upstream], message: `Rebase ${targetName} onto ${upstreamName}`, metadata, createdAt, entries: structuredClone(rebased) };
        state.refs[targetName] = encoded.oid; state.worktrees[targetName] = rebased;
        let workspaceRevision: number | undefined;
        if (this.env.UNIFIED_WORKSPACE_ENABLED === "true") {
          const delta = await this.gitDelta(scope, targetEntries, rebased);
          if (delta.length) workspaceRevision = await this.publishGitChanges(scope, targetName, target, delta);
        } else await this.publishWorkspaceState(scope, state, targetName, targetEntries);
        await this.save(state);
        return Response.json({ status: "AUTO_REBASED", commitsBehind, baseCommit: common, upstreamHead: upstream, commit_id: encoded.oid, overlappingFiles: [], ...(workspaceRevision === undefined ? {} : { workspace_revision: workspaceRevision }) });
      }
      if (op === "merge-pull-request" && request.method === "POST") {
        const rank = String(body.reviewerRank ?? body.reviewer_rank ?? "");
        if (rank !== "admin" && rank !== "owner") return jsonError("Only an admin or owner may merge a pull request", 403);
        op = "merge";
        body.target = body.baseBranch ?? "main";
        body.source = body.forkBranch ?? branch;
      }
      if (op === "compare" && request.method === "GET") {
        const base = this.resolve(
          state,
          url.searchParams.get("base") ?? url.searchParams.get("baseRef")
        );
        const head = this.resolve(
          state,
          url.searchParams.get("head") ?? url.searchParams.get("headRef")
        );
        if (!base || !head) return jsonError("Reference not found", 404);
        const baseAncestors = this.ancestors(state, base);
        const headAncestors = this.ancestors(state, head);
        const ahead = [...headAncestors.keys()].filter(
          (oid) => !baseAncestors.has(oid)
        ).length;
        const behind = [...baseAncestors.keys()].filter(
          (oid) => !headAncestors.has(oid)
        ).length;
        return Response.json({
          base,
          head,
          ahead,
          behind,
          files: await this.changedFiles(
            scope,
            state.commits[base]!.entries,
            state.commits[head]!.entries
          ),
        });
      }
      if (op === "checkout" && request.method === "POST") {
        state.head = branch;
        await this.save(state);
        return Response.json({ branch, commit_id: state.refs[branch] });
      }
      if (op === "diff" && request.method === "GET") {
        const from = url.searchParams.get("from");
        const to = url.searchParams.get("to");
        const a = from ? state.commits[from]?.entries : {};
        const b = to ? state.commits[to]?.entries : state.worktrees[branch];
        if (!a || !b) return jsonError("Commit not found", 404);
        const paths = [
          ...new Set([...Object.keys(a), ...Object.keys(b)]),
        ].sort();
        return Response.json({
          data: paths
            .filter((p) => a[p]?.oid !== b[p]?.oid)
            .map((path) => ({
              path,
              status: !a[path] ? "added" : !b[path] ? "deleted" : "modified",
              before: a[path]?.oid,
              after: b[path]?.oid,
            })),
        });
      }
      if (op === "merge" && request.method === "POST") {
        const targetName = String(body.target ?? "main").replace(
          /^refs\/heads\//,
          ""
        );
        const sourceName = String(body.source ?? branch).replace(
          /^refs\/heads\//,
          ""
        );
        const target = state.refs[targetName];
        const source = state.refs[sourceName];
        if (!source || target === undefined)
          return jsonError("Reference not found", 404);
        const hasExpectedWorkspaceHead = body.expected_workspace_revision !== undefined || body.expected_workspace_manifest_hash !== undefined;
        if (hasExpectedWorkspaceHead && (!Number.isSafeInteger(body.expected_workspace_revision) || Number(body.expected_workspace_revision) < 1 ||
            typeof body.expected_workspace_manifest_hash !== "string" || !/^[a-f0-9]{64}$/.test(body.expected_workspace_manifest_hash))) {
          return jsonError("Invalid expected workspace head");
        }
        const expectedWorkspaceHead = hasExpectedWorkspaceHead ? {
          revision: Number(body.expected_workspace_revision), manifestHash: body.expected_workspace_manifest_hash as string,
        } : undefined;
        if (expectedWorkspaceHead && this.env.UNIFIED_WORKSPACE_ENABLED !== "true") return jsonError("Expected workspace heads require unified checked publication", 409);
        const assertExpectedWorkspaceHead = async () => {
          if (!expectedWorkspaceHead) return;
          const response = await this.coordinatorRequest(scope, `/v1/head?branch=${encodeURIComponent(targetName)}`);
          if (!response.ok) throw new Error(`workspace_publication_head_unavailable:${response.status}`);
          const value = await response.json() as { head?: { revision?: number; manifestHash?: string } };
          if (value.head?.revision !== expectedWorkspaceHead.revision || value.head.manifestHash !== expectedWorkspaceHead.manifestHash) {
            throw new Error("workspace_publication_head_changed");
          }
        };
        if (body.expected_head !== undefined && body.expected_head !== target)
          return jsonError("Head changed", 409);
        if (body.expected_source !== undefined && body.expected_source !== source)
          return jsonError("Source head changed", 409);
        if (target === source || this.ancestors(state, target).has(source)) {
          await assertExpectedWorkspaceHead();
          return Response.json({ commit_id: target, fast_forward: false, merged: true, already_integrated: true, branch: targetName });
        }
        if (!target || this.ancestors(state, source).has(target)) {
          const previousEntries = target ? state.commits[target]!.entries : {};
          const nextEntries = state.commits[source]!.entries;
          let workspaceRevision: number | undefined;
          if (this.env.UNIFIED_WORKSPACE_ENABLED === "true") {
            const delta = await this.gitDelta(scope, previousEntries, nextEntries);
            if (delta.length) workspaceRevision = await this.publishGitChanges(scope, targetName, target ?? null, delta, expectedWorkspaceHead);
            else await assertExpectedWorkspaceHead();
          }
          state.refs[targetName] = source;
          state.worktrees[targetName] = structuredClone(
            nextEntries
          );
          if (this.env.UNIFIED_WORKSPACE_ENABLED !== "true") await this.publishWorkspaceState(scope, state, targetName, previousEntries);
          else await this.save(state);
          return Response.json({
            commit_id: source,
            fast_forward: true,
            branch: targetName,
            ...(workspaceRevision === undefined ? {} : { workspace_branch: targetName, workspace_revision: workspaceRevision }),
            event: { type: "workspace.merged", branch: targetName, source: sourceName, reviewerId: body.reviewerId ?? null },
          });
        }
        const common = [...this.ancestors(state, target).keys()].find((oid) =>
          this.ancestors(state, source).has(oid)
        );
        if (!common) return jsonError("No merge base", 409);
        const baseEntries = state.commits[common]!.entries;
        const ours = state.commits[target]!.entries;
        const theirs = state.commits[source]!.entries;
        const merged: Entries = structuredClone(ours);
        const conflicts: string[] = [];
        const conflictDetails: MergeConflictDetail[] = [];
        const sourceChangedPaths = new Set<string>();
        const textCandidates = new Map<string, { content: Uint8Array; baseHash: string; targetHash: string; sourceHash: string; resultHash: string; algorithm: MergeResolution["algorithm"] }>();
        for (const path of new Set([
          ...Object.keys(baseEntries),
          ...Object.keys(ours),
          ...Object.keys(theirs),
        ])) {
          const baseOid = baseEntries[path]?.oid,
            ourOid = ours[path]?.oid,
            theirOid = theirs[path]?.oid;
          if (theirOid !== baseOid) sourceChangedPaths.add(path);
          if (ourOid === theirOid) continue;
          if (ourOid === baseOid) {
            if (theirs[path]) merged[path] = theirs[path]!;
            else delete merged[path];
          } else if (theirOid !== baseOid) {
            const baseEntry = baseEntries[path];
            const targetEntry = ours[path];
            const sourceEntry = theirs[path];
            let reason = "overlapping_change";
            if (!baseEntry || !targetEntry || !sourceEntry) reason = "delete_edit_or_path_collision";
            else if (!isAutomaticTextMergePath(path) || !isInlineTextContentType(inferWorkspaceContentType(path))) reason = "review_required";
            else if ([baseEntry, targetEntry, sourceEntry].some(entry => entry.size > THREE_WAY_TEXT_MERGE_MAX_BYTES)) reason = "size_limit";
            else {
              const readTextBlob = async (entry: TreeEntry): Promise<Uint8Array> => {
                const object = await this.readVerifiedObject(scope, entry.oid);
                if (object.type !== "blob" || object.body.byteLength !== entry.size || await sha256(object.body) !== entry.hash)
                  throw new Error("Merge input blob integrity check failed");
                return object.body;
              };
              const [baseBytes, targetBytes, sourceBytes] = await Promise.all([
                readTextBlob(baseEntry), readTextBlob(targetEntry), readTextBlob(sourceEntry),
              ]);
              const candidate = mergeThreeWayText(baseBytes, targetBytes, sourceBytes);
              if (candidate.status === "merged") {
                const resultHash = await sha256(candidate.content);
                textCandidates.set(path, { content: candidate.content, baseHash: baseEntry.hash, targetHash: targetEntry.hash,
                  sourceHash: sourceEntry.hash, resultHash, algorithm: candidate.algorithm });
                continue;
              }
              reason = candidate.reason;
            }
            conflicts.push(path);
            conflictDetails.push({ path, baseHash: baseEntry?.hash ?? null, targetHash: targetEntry?.hash ?? null,
              sourceHash: sourceEntry?.hash ?? null, reason });
          }
        }
        const targetPaths = new Set(Object.keys(ours));
        for (const collision of findWorkspacePathCollisions(Object.keys(merged))) {
          if (targetPaths.has(collision.firstPath) && targetPaths.has(collision.secondPath)) continue;
          const changedPath = sourceChangedPaths.has(collision.secondPath) ? collision.secondPath
            : sourceChangedPaths.has(collision.firstPath) ? collision.firstPath : undefined;
          if (!changedPath || conflicts.includes(changedPath)) continue;
          const otherPath = changedPath === collision.firstPath ? collision.secondPath : collision.firstPath;
          conflicts.push(changedPath);
          conflictDetails.push({ path: changedPath, otherPath, baseHash: baseEntries[changedPath]?.hash ?? null,
            targetHash: ours[changedPath]?.hash ?? null, sourceHash: theirs[changedPath]?.hash ?? null, reason: collision.reason });
        }
        if (conflicts.length)
          return Response.json(
            { error: "Merge conflict", conflicts, conflict_details: conflictDetails },
            { status: 409 }
          );
        const mergeResolutions: MergeResolution[] = [];
        for (const [path, candidate] of textCandidates) {
          const blob = await encodeGitObject("blob", candidate.content);
          await this.putObject(scope, blob.oid, blob.bytes);
          merged[path] = { path, oid: blob.oid, size: candidate.content.byteLength, hash: candidate.resultHash };
          mergeResolutions.push({ path, baseHash: candidate.baseHash, targetHash: candidate.targetHash,
            sourceHash: candidate.sourceHash, resultHash: candidate.resultHash, algorithm: candidate.algorithm });
        }
        state.worktrees[targetName] = merged;
        const metadata = validateMetadata(body.metadata ?? {
          agent_role: "reviewer", user_goal: `Merge ${sourceName} into ${targetName}`,
          task_id: "pull-request-merge", rationale: `Approved by ${String(body.reviewerId ?? "reviewer")}`,
          thread_id: "team-room", tool_turn_id: crypto.randomUUID(),
        });
        const hierarchy = await encodeTreeHierarchy(merged);
        await Promise.all(
          hierarchy.objects.map((object) =>
            this.putObject(scope, object.oid, object.bytes)
          )
        );
        const createdAt = new Date().toISOString();
        const message = String(
          body.message ?? `Merge ${sourceName} into ${targetName}`
        ).slice(0, 10_000);
        const encoded = await encodeGitObject(
          "commit",
          commitBody(
            hierarchy.root.oid,
            [target, source],
            message,
            metadata,
            createdAt
          )
        );
        await this.putObject(scope, encoded.oid, encoded.bytes);
        state.commits[encoded.oid] = {
          oid: encoded.oid,
          tree: hierarchy.root.oid,
          parent: target,
          parents: [target, source],
          message,
          metadata,
          createdAt,
          entries: structuredClone(merged),
          ...(mergeResolutions.length ? { mergeResolutions } : {}),
        };
        let workspaceRevision: number | undefined;
        if (this.env.UNIFIED_WORKSPACE_ENABLED === "true") {
          const delta = await this.gitDelta(scope, ours, merged);
          if (delta.length) workspaceRevision = await this.publishGitChanges(scope, targetName, target, delta, expectedWorkspaceHead);
          else await assertExpectedWorkspaceHead();
        }
        state.refs[targetName] = encoded.oid;
        if (this.env.UNIFIED_WORKSPACE_ENABLED !== "true") await this.publishWorkspaceState(scope, state, targetName, ours);
        else await this.save(state);
        return Response.json(
          {
            commit_id: encoded.oid,
            fast_forward: false,
            merged: true,
            branch: targetName,
            ...(workspaceRevision === undefined ? {} : { workspace_revision: workspaceRevision }),
            parents: [target, source],
            merge_resolutions: mergeResolutions,
            event: { type: "workspace.merged", branch: targetName, source: sourceName, reviewerId: body.reviewerId ?? null },
          },
          { status: 201 }
        );
      }
      if (op === "rollback" && request.method === "POST") {
        const commit = state.commits[String(body.commit_id ?? "")];
        if (!commit) return jsonError("Commit not found", 404);
        const expected = body.expected_head;
        const currentHead = state.refs[branch];
        if (expected !== undefined && expected !== currentHead) return jsonError("Head changed", 409);
        const restored = structuredClone(commit.entries);
        const metadata = validateMetadata(body.metadata ?? {
          agent_role: "repository-restore", user_goal: `Restore ${commit.oid}`,
          task_id: String(body.task_id ?? "restore"), rationale: `Restored repository content from ${commit.oid}`,
          thread_id: String(body.thread_id ?? "repository"), tool_turn_id: String(body.tool_turn_id ?? crypto.randomUUID()),
        });
        const hierarchy = await encodeTreeHierarchy(restored);
        await Promise.all(hierarchy.objects.map((object) => this.putObject(scope, object.oid, object.bytes)));
        const createdAt = new Date().toISOString();
        const message = String(body.message ?? `Restore ${commit.oid}`).slice(0, 10_000);
        const encoded = await encodeGitObject("commit", commitBody(hierarchy.root.oid, currentHead ?? undefined, message, metadata, createdAt));
        await this.putObject(scope, encoded.oid, encoded.bytes);
        let workspaceRevision: number | undefined;
        if (this.env.UNIFIED_WORKSPACE_ENABLED === "true") {
          const changes = await this.gitDelta(scope, state.worktrees[branch]!, restored);
          if (changes.length) workspaceRevision = await this.publishGitChanges(scope, branch, currentHead ?? null, changes);
        }
        state.worktrees[branch] = restored;
        state.commits[encoded.oid] = {
          oid: encoded.oid, tree: hierarchy.root.oid, ...(currentHead ? { parent: currentHead, parents: [currentHead] } : {}),
          message, metadata, createdAt, entries: structuredClone(restored),
        };
        state.refs[branch] = encoded.oid;
        await this.save(state);
        return Response.json({ branch, commit_id: encoded.oid, restored_from: commit.oid, parent: currentHead ?? null,
          ...(workspaceRevision === undefined ? {} : { workspace_branch: branch, workspace_revision: workspaceRevision }) }, { status: 201 });
      }
      if (op === "history" && request.method === "GET") {
        let currentOid =
          url.searchParams.get("at") ?? state.refs[branch] ?? undefined;
        const commits = [];
        while (currentOid && state.commits[currentOid]) {
          const rec = state.commits[currentOid]!;
          commits.push(rec);
          currentOid = rec.parent;
        }
        const dualRead = await this.verifyWorkspaceProjection(scope, branch, state.worktrees[branch]!);
        return Response.json({ data: commits, count: commits.length, ...(dualRead.enabled ? { workspace_dual_read: dualRead } : {}) });
      }
      if (op === "blame" && request.method === "GET") {
        const path = normalizePath(url.searchParams.get("path") ?? "");
        let currentOid =
          url.searchParams.get("at") ?? state.refs[branch] ?? undefined;
        const history = [];
        while (currentOid && state.commits[currentOid]) {
          const rec = state.commits[currentOid]!;
          const parentOid = rec.parent
            ? state.commits[rec.parent]?.entries[path]?.oid
            : undefined;
          const currentFileOid = rec.entries[path]?.oid;
          if (currentFileOid && currentFileOid !== parentOid) {
            history.push({
              oid: rec.oid,
              message: rec.message,
              metadata: rec.metadata,
              createdAt: rec.createdAt,
            });
          }
          currentOid = rec.parent;
        }
        if (history.length === 0)
          return jsonError("File not found in history", 404);
        const tip = this.resolve(state, url.searchParams.get("at") ?? branch);
        const tipEntry = tip ? state.commits[tip]?.entries[path] : undefined;
        const lines = (await this.blobText(scope, tipEntry)).split("\n");
        const blame = [];
        for (let index = 0; index < lines.length; index++) {
          let oid = tip!;
          let owner = state.commits[oid]!;
          while (owner.parent) {
            const parent = state.commits[owner.parent]!;
            const currentLines = (
              await this.blobText(scope, owner.entries[path])
            ).split("\n");
            const parentLines = (
              await this.blobText(scope, parent.entries[path])
            ).split("\n");
            if (currentLines[index] !== parentLines[index]) break;
            owner = parent;
            oid = parent.oid;
          }
          blame.push({
            line: index + 1,
            content: lines[index],
            commit_oid: oid,
            author: owner.metadata.agent_role,
            metadata: owner.metadata,
            createdAt: owner.createdAt,
          });
        }
        return Response.json({
          path,
          latest: history[0],
          history,
          lines: blame,
        });
      }
      if (op === "head" && request.method === "GET") {
        return Response.json({
          branch: state.head,
          commit_id: state.refs[state.head],
        });
      }
      if (op === "cleanup" && request.method === "POST") {
        const names = body.branch
          ? [String(body.branch)]
          : [...state.temporary];
        for (const name of names) {
          if (state.temporary.includes(name) && name !== state.head) {
            delete state.refs[name];
            delete state.worktrees[name];
            state.temporary = state.temporary.filter((v) => v !== name);
          }
        }
        await this.save(state);
        return Response.json({
          deleted: names.filter((n) => !(n in state.refs)),
        });
      }
      if (op === "gc" && request.method === "POST") {
        return Response.json(await this.collectUnreachableObjects(scope, state));
      }
      return jsonError("Route not found", 404);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Invalid request";
      const coordinatorStatus = /^workspace_publication_(?:stage|open|head|receipt)_\w+:(\d{3})$/.exec(message)?.[1];
      const status = message.startsWith("workspace_publication_conflict:") ? 409
        : message === "workspace_publication_head_changed" ? 409
        : message.startsWith("workspace_publication_interrupted:") ? 503
        : message.startsWith("workspace_publication_limit_exceeded:") ? 413
        : coordinatorStatus ? Number(coordinatorStatus)
        : message.startsWith("workspace_publication_requires_coordinator") || message.startsWith("workspace_publication_head_unavailable:") || message.startsWith("workspace_publication_receipt_unavailable:") ? 503
        : /workspace_publication_|integrity check failed|object missing|malformed tree|reachable commit metadata missing/i.test(message) ? 500 : 400;
      return jsonError(message, status);
    }
  }
}
traceClass(RepositoryDO);
