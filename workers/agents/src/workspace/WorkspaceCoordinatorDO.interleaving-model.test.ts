import { mintInternalToken } from "@naelao/http";
import { describe, expect, it } from "vitest";
import { WorkspaceCoordinatorDO } from "./WorkspaceCoordinatorDO.js";
import { sha256Hex } from "./workspace-contract.js";

// D15-02 (master spec D15.M1.3, line 5910): reference-model test for stage, checkpoint,
// head reads, content GC and erase interleavings. fast-check is not a dependency of the
// workspace packages, so the interleavings come from a seeded PRNG. A failure names its seed
// and step so it can be replayed. Branch and merge are covered by the second test.

const scope = { tenantId: "tenant", spaceId: "space", projectId: "project", jurisdiction: "global" as const };
const scopePrefix = `workspace-v1/${scope.tenantId}/${scope.spaceId}/${scope.projectId}/${scope.jurisdiction}`;
const PATHS = ["a.txt", "b.txt", "c.txt", "d.txt"];
const CONTENTS = ["x", "y", "z"];
// Spec T1: 1,000 random interleavings of two writers. Each seed is one interleaving of STEPS operations.
const SEEDS = Array.from({ length: 1000 }, (_, index) => index + 1);
const STEPS = 120;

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
    // Paginates like R2: `limit` objects per page, `cursor` resumes after the previous page.
    async list({ prefix, limit = 1000, cursor }: { prefix: string; limit?: number; cursor?: string }) {
      const keys = [...objects.keys()].filter(key => key.startsWith(prefix)).sort();
      const start = cursor ? Number(cursor) : 0;
      const end = Math.min(keys.length, start + limit);
      const truncated = end < keys.length;
      return {
        objects: keys.slice(start, end).map(key => ({ key, etag: key, size: objects.get(key)!.byteLength, uploaded: new Date(0), httpMetadata: {}, customMetadata: {} })),
        truncated,
        ...(truncated ? { cursor: String(end) } : {}),
      };
    },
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

// Small deterministic PRNG (mulberry32). Replaces fast-check for this workspace.
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Change = { path: string; expectedHash: string | null; content: string | null };
type Model = { revision: number; files: Map<string, string> };

const bytesOf = (content: string) => new TextEncoder().encode(content);
const hashOf = (content: string) => sha256Hex(bytesOf(content));

// Reference semantics of checked publication: a stale base revision is refused, a changed
// path conflicts (nothing applied), otherwise every change applies atomically and the
// revision advances only when the manifest changes.
async function modelCheckpoint(model: Model, changes: Change[], baseRevision: number):
  Promise<{ kind: "base_mismatch" } | { kind: "conflicted"; conflicts: string[] } | { kind: "applied"; changed: boolean }> {
  if (baseRevision !== model.revision) return { kind: "base_mismatch" };
  const conflicts = changes.filter(change => (model.files.get(change.path) ?? null) !== change.expectedHash).map(change => change.path);
  if (conflicts.length) return { kind: "conflicted", conflicts };
  const next = new Map(model.files);
  for (const change of changes) {
    if (change.content === null) next.delete(change.path);
    else next.set(change.path, await hashOf(change.content));
  }
  const changed = next.size !== model.files.size || [...next].some(([path, hash]) => model.files.get(path) !== hash);
  if (changed) { model.files = next; model.revision += 1; }
  return { kind: "applied", changed };
}

async function readHead(instance: WorkspaceCoordinatorDO): Promise<{ revision: number; manifestHash: string }> {
  const response = await call(instance, "/v1/head?branch=main");
  expect(response.status).toBe(200);
  return (await response.json() as { head: { revision: number; manifestHash: string } }).head;
}

async function readFiles(instance: WorkspaceCoordinatorDO): Promise<Map<string, string>> {
  const response = await call(instance, "/v1/read?branch=main");
  expect(response.status).toBe(200);
  const body = await response.json() as { entries: Array<{ path: string; sha256: string }> };
  return new Map(body.entries.map(entry => [entry.path, entry.sha256]));
}

async function runSeed(seed: number): Promise<void> {
  const random = prng(seed);
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const ctx = setup();
  const initialContent = "base";
  const baseKey = `${scopePrefix}/content/${await hashOf(initialContent)}`;
  ctx.objects.set(baseKey, bytesOf(initialContent));
  const initialized = await call(ctx.instance, "/v1/initialize", { scope, branch: "main", entries: [{ path: "base.txt", sha256: await hashOf(initialContent), size: bytesOf(initialContent).byteLength, executable: false, objectKey: baseKey }] });
  expect(initialized.status).toBe(200);
  const model: Model = { revision: 1, files: new Map([["base.txt", await hashOf(initialContent)]]) };

  const sessions: Array<{ id: string; snapshot: Map<string, string> }> = [];
  for (let i = 0; i < 2; i += 1) {
    const opened = await call(ctx.instance, "/v1/open", { scope, branch: "main", actorId: `actor-${i}`, runtimeId: "runtime", allocationGeneration: 1 });
    expect(opened.status).toBe(200);
    const { session } = await opened.json() as { session: { id: string } };
    sessions.push({ id: session.id, snapshot: new Map(model.files) });
  }
  const pendingStages: Array<{ sessionId: string; stageId: string; changes: Change[] }> = [];
  let stageCounter = 0;
  let lastOp = "";
  const where = (step: number) => `seed ${seed} step ${step} op ${lastOp}`;

  const randomChange = async (snapshot: Map<string, string>): Promise<Change> => {
    const path = pick(PATHS);
    const expectedHash = snapshot.get(path) ?? null;
    const content = random() < 0.2 ? null : pick(CONTENTS);
    return { path, expectedHash, content };
  };

  // While a content GC pass is running (lock held across steps) checkpoints are refused with 423
  // and change nothing; the model tracks that window instead of treating it as a failure.
  let gcRunning = false;
  const runGcStep = async (step: number) => {
    const response = await call(ctx.instance, "/v1/gc/content", {});
    expect(response.status, where(step)).toBe(200);
    const body = await response.json() as { phase: string; hasMore: boolean };
    gcRunning = body.hasMore;
  };
  const expectRefusedDuringGc = async (response: Response, step: number) => {
    expect(response.status, where(step)).toBe(423);
    expect(await response.json(), where(step)).toMatchObject({ error_code: "workspace_gc_in_progress" });
  };

  for (let step = 0; step < STEPS; step += 1) {
    const roll = random();
    const session = pick(sessions);
    lastOp = roll < 0.2 ? "refresh" : roll < 0.5 ? "checkpoint" : roll < 0.7 ? "stage" : roll < 0.85 ? "stage-checkpoint" : roll < 0.92 ? "gc-content" : "gc-staging";
    if (roll < 0.2) {
      // Refresh a session's snapshot from the store; the store must equal the model.
      const head = await readHead(ctx.instance);
      expect(head.revision, where(step)).toBe(model.revision);
      session.snapshot = await readFiles(ctx.instance) as Map<string, string>;
      expect(new Map(session.snapshot), where(step)).toEqual(new Map(model.files));
    } else if (roll < 0.5) {
      // Direct checkpoint: stale expectedHash from the snapshot, base revision fresh or stale.
      const change = await randomChange(session.snapshot);
      const fresh = await readHead(ctx.instance);
      const useStaleBase = random() < 0.15;
      const baseRevision = useStaleBase ? model.revision - 1 : fresh.revision;
      const idempotencyKey = `cp-${seed}-${step}`;
      const response = await call(ctx.instance, "/v1/checkpoint", {
        sessionId: session.id, allocationGeneration: 1, fence: 0, baseRevision, idempotencyKey,
        changes: [{ path: change.path, expectedHash: change.expectedHash, contentBase64: change.content === null ? null : btoa(change.content) }],
      });
      if (gcRunning) { await expectRefusedDuringGc(response, step); }
      else {
        const expected = await modelCheckpoint(model, [change], baseRevision);
        const body = await response.json() as { publication?: { status: string; conflicts?: Array<{ path: string }> }; error_code?: string };
        if (expected.kind === "base_mismatch") {
          expect(response.status, where(step)).toBe(409);
          expect(body.error_code, where(step)).toBe("base_revision_mismatch");
        } else if (expected.kind === "conflicted") {
          expect(response.status, where(step)).toBe(409);
          expect(body.publication?.status, where(step)).toBe("conflicted");
          expect(body.publication?.conflicts?.map(item => item.path), where(step)).toEqual(expected.conflicts);
        } else {
          expect(response.status, where(step)).toBe(200);
          expect(body.publication?.status, where(step)).toBe(expected.changed ? "published" : "noop");
        }
      }
    } else if (roll < 0.7) {
      // Stage a change now; it is checkpointed later, after other writers may have moved the head.
      const change = await randomChange(session.snapshot);
      const stageId = `st-${seed}-${stageCounter++}`;
      const response = await call(ctx.instance, "/v1/stage", {
        sessionId: session.id, stageId, allocationGeneration: 1, fence: 0,
        changes: [{ path: change.path, expectedHash: change.expectedHash, contentBase64: change.content === null ? null : btoa(change.content) }],
      });
      expect(response.status, where(step)).toBe(200);
      pendingStages.push({ sessionId: session.id, stageId, changes: [change] });
    } else if (roll < 0.85 && pendingStages.length) {
      // Checkpoint a staged change by stage id, with the same model semantics as a direct checkpoint.
      const index = Math.floor(random() * pendingStages.length);
      const [staged] = pendingStages.splice(index, 1);
      const fresh = await readHead(ctx.instance);
      const response = await call(ctx.instance, "/v1/checkpoint", {
        sessionId: staged!.sessionId, allocationGeneration: 1, fence: 0, baseRevision: fresh.revision,
        idempotencyKey: `stage-${seed}-${step}`, stageId: staged!.stageId,
      });
      if (gcRunning) await expectRefusedDuringGc(response, step);
      else {
        const expected = await modelCheckpoint(model, staged!.changes, fresh.revision);
        const body = await response.json() as { publication?: { status: string } };
        expect(response.status, where(step)).toBe(expected.kind === "conflicted" ? 409 : 200);
        expect(body.publication?.status, where(step)).toBe(expected.kind === "conflicted" ? "conflicted" : expected.changed ? "published" : "noop");
      }
    } else if (roll < 0.92) {
      // Drive one content GC step. A pass runs over several steps; checkpoints wait for it.
      await runGcStep(step);
    } else {
      // Staging GC must never remove bytes that a pending stage still needs.
      // Staging GC does not take the content lock, so it may run inside a content GC pass.
      expect((await call(ctx.instance, "/v1/gc/staging", {})).status, where(step)).toBe(200);
    }

    // Invariants after every step: the store equals the model, every live file's bytes survive GC,
    // and no upload intent is left behind.
    const head = await readHead(ctx.instance);
    expect(head.revision, where(step)).toBe(model.revision);
    expect(await readFiles(ctx.instance), where(step)).toEqual(model.files);
    for (const hash of model.files.values()) {
      expect(ctx.objects.has(`${scopePrefix}/content/${hash}`), where(step) + ` hash ${hash} gcRunning ${gcRunning}`).toBe(true);
    }
    expect([...ctx.storage.values.keys()].filter(key => key.startsWith("upload-intent:")), where(step)).toEqual([]);
  }
  // Finish any running GC pass before the drain.
  for (let guard = 0; gcRunning && guard < 5000; guard += 1) await runGcStep(STEPS);
  expect(gcRunning, `seed ${seed} gc drain`).toBe(false);

  // Drain: every pending stage either publishes or conflicts, and the store still equals the model.
  for (const staged of pendingStages.splice(0)) {
    const fresh = await readHead(ctx.instance);
    const expected = await modelCheckpoint(model, staged.changes, fresh.revision);
    const response = await call(ctx.instance, "/v1/checkpoint", {
      sessionId: staged.sessionId, allocationGeneration: 1, fence: 0, baseRevision: fresh.revision,
      idempotencyKey: `drain-${seed}-${staged.stageId}`, stageId: staged.stageId,
    });
    expect(response.status, `seed ${seed} drain`).toBe(expected.kind === "conflicted" ? 409 : 200);
  }
  expect(await readFiles(ctx.instance), `seed ${seed} drain`).toEqual(model.files);

  // Erase is terminal: it admits, sweeps every object under the scope and rejects later writes.
  const erasureScope = scope;
  expect((await call(ctx.instance, "/v1/erase/admission", { confirm: true, scope: erasureScope })).status).toBe(200);
  const erased = await call(ctx.instance, "/v1/erase", { confirm: true, scope: erasureScope });
  expect(erased.status, `seed ${seed} erase`).toBe(200);
  expect([...ctx.objects.keys()].filter(key => key.startsWith(scopePrefix)), `seed ${seed} erase objects`).toEqual([]);
  const afterErase = await call(ctx.instance, "/v1/checkpoint", {
    sessionId: sessions[0]!.id, allocationGeneration: 1, fence: 0, baseRevision: model.revision,
    idempotencyKey: `after-erase-${seed}`, changes: [{ path: "late.txt", expectedHash: null, contentBase64: btoa("late") }],
  });
  expect(afterErase.status, `seed ${seed} after erase`).toBe(410);
  expect([...ctx.objects.keys()].filter(key => key.startsWith(scopePrefix)), `seed ${seed} after erase`).toEqual([]);
}

describe("WorkspaceCoordinatorDO interleaving reference model (D15-02)", () => {
  it("1,000 seeded interleavings of two writers match the reference model with no lost update", async () => {
    for (const seed of SEEDS) await runSeed(seed);
  }, 900_000);
});

// Merge model: a worker branch and main are edited independently, then merged. A path the branch
// changed applies when main left it alone or made the same change; otherwise the whole merge is
// refused and main stays as it was. `.bin` paths keep automatic text merging out of the model.
const MERGE_PATHS = ["a.bin", "b.bin", "c.bin", "d.bin"];

async function runMergeSeed(seed: number): Promise<"applied" | "conflicted"> {
  const random = prng(seed);
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const ctx = setup();
  const baseHash = await hashOf("base");
  const baseKey = `${scopePrefix}/content/${baseHash}`;
  ctx.objects.set(baseKey, bytesOf("base"));
  const entries = MERGE_PATHS.slice(0, 2).map(path => ({ path, sha256: baseHash, size: 4, executable: false, objectKey: baseKey }));
  expect((await call(ctx.instance, "/v1/initialize", { scope, branch: "main", entries })).status).toBe(200);
  const base = new Map(entries.map(entry => [entry.path, entry.sha256]));
  expect((await call(ctx.instance, "/v1/branch", { scope, sourceBranch: "main", branch: "runs/worker" })).status).toBe(200);
  const open = async (branch: string, actorId: string) => {
    const response = await call(ctx.instance, "/v1/open", { scope, branch, actorId, runtimeId: "runtime", allocationGeneration: 1 });
    expect(response.status, `seed ${seed} open ${branch}`).toBe(200);
    return (await response.json() as { session: { id: string } }).session.id;
  };
  const writers = [
    { session: await open("main", "owner"), model: { revision: 1, files: new Map(base) } as Model },
    { session: await open("runs/worker", "worker"), model: { revision: 1, files: new Map(base) } as Model },
  ];
  for (let step = 0, steps = 1 + Math.floor(random() * 8); step < steps; step += 1) {
    const writer = pick(writers);
    const path = pick(MERGE_PATHS);
    const content = random() < 0.2 ? null : pick(CONTENTS);
    const changes = [{ path, expectedHash: writer.model.files.get(path) ?? null, content }];
    const baseRevision = writer.model.revision;
    await modelCheckpoint(writer.model, changes, baseRevision);
    const response = await call(ctx.instance, "/v1/checkpoint", {
      sessionId: writer.session, allocationGeneration: 1, fence: 0, baseRevision, idempotencyKey: `m-${seed}-${step}`,
      changes: changes.map(change => ({ path, expectedHash: change.expectedHash, contentBase64: content === null ? null : btoa(content) })),
    });
    expect(response.status, `seed ${seed} step ${step}`).toBe(200);
  }
  const [main, worker] = writers.map(writer => writer.model.files) as [Map<string, string>, Map<string, string>];
  const expected = new Map(main);
  const conflicts: string[] = [];
  for (const path of MERGE_PATHS) {
    const [before, ours, theirs] = [base.get(path), main.get(path), worker.get(path)];
    if (theirs === before) continue;
    if (ours !== before && ours !== theirs) conflicts.push(path);
    else if (theirs === undefined) expected.delete(path);
    else expected.set(path, theirs);
  }
  const request = { sessionId: writers[1]!.session, targetBranch: "main", allocationGeneration: 1, fence: 0, idempotencyKey: `merge-${seed}` };
  const merged = await call(ctx.instance, "/v1/merge", request);
  const body = await merged.json() as { publication?: { status: string; conflicts?: Array<{ path: string }> } };
  if (conflicts.length) {
    expect(body.publication?.status, `seed ${seed} merge`).toBe("conflicted");
    expect(body.publication?.conflicts?.map(item => item.path).sort(), `seed ${seed} conflicts`).toEqual(conflicts);
    expect(await readFiles(ctx.instance), `seed ${seed} main unchanged`).toEqual(main);
  } else {
    expect(merged.status, `seed ${seed} merge ${JSON.stringify(body)}`).toBe(200);
    expect(await readFiles(ctx.instance), `seed ${seed} merged main`).toEqual(expected);
  }
  // A retried merge returns the recorded outcome and changes nothing more.
  const head = await readHead(ctx.instance);
  const replay = await call(ctx.instance, "/v1/merge", request);
  expect((await replay.json() as { publication?: { status: string } }).publication?.status, `seed ${seed} replay`).toBe(body.publication?.status);
  expect(await readHead(ctx.instance), `seed ${seed} replay head`).toEqual(head);
  return conflicts.length ? "conflicted" : "applied";
}

describe("WorkspaceCoordinatorDO branch merge reference model (D15-02)", () => {
  it("500 seeded branch merges apply or refuse as the model says", async () => {
    const outcomes = { applied: 0, conflicted: 0 };
    for (let seed = 1; seed <= 500; seed += 1) outcomes[await runMergeSeed(seed)] += 1;
    expect(outcomes.applied).toBeGreaterThan(50);
    expect(outcomes.conflicted).toBeGreaterThan(50);
  }, 900_000);
});
