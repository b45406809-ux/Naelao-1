/**
 * ConcurrencyDO (spec §28 "DO Deep Dive: ConcurrencyDO", byte ~551944) — "enforces how many
 * agent runs a user can have active simultaneously." This build wires it specifically to cap
 * simultaneous SUB-AGENT TREES per (spaceId, accountKey): the existing MAX_SUB_AGENTS_PER_SPAWN
 * (16) bounds the fan-out WITHIN one agent.spawn call; this bounds how many separate spawn
 * trees can be running AT THE SAME TIME across an account, so a runaway or malicious caller
 * can't fire off spawn-tree after spawn-tree and exhaust the account's execution capacity.
 * General enough to gate ordinary agent runs too later — same acquire/release contract the
 * spec describes for that case.
 *
 * Deadlock fix (spec gap "ConcurrencyDO — Deadlock Scenario", byte ~1602578): the spec's
 * described design leaves a slot held forever if the holder crashes before releasing. Every
 * acquired slot here carries its own TTL (expires_at) and a DO Alarm sweeps expired slots —
 * so a crashed/evicted holder's slot is reclaimed automatically, not leaked.
 *
 * Race fix (spec gap "ConcurrencyDO — check-then-insert race"): acquire() does its COUNT and
 * its INSERT in the same synchronous DO SQLite call sequence with no `await` between them, so
 * two concurrent acquire() calls can never both observe the same under-the-limit count and
 * both succeed — the DO's single-threaded execution model makes this atomic by construction.
 *
 * WS-7 (audit plan) — DO-naming exception, documented not normalized: callers address this DO by
 * a plain server-derived key (spaceId/accountKey), not the HMAC-SHA256(tenantId, secret):type:id
 * convention SpaceDO/NaelaoAgentDO use (G-BA01). Same rationale as TaskDO's exception (see its
 * file header): the key is never a raw client-supplied value forwarded as-is, so there's no
 * cross-tenant enumeration path through this worker's own API — only a compromised worker with
 * direct DO-binding access could enumerate names, already mitigated by workers_dev=false +
 * requireInternalHmac. Deferred, not dropped, pending a live-migration plan.
 */

import { DurableObject } from "cloudflare:workers";
import { readBoundedRequestBytes, RequestBodyTooLargeError, verifyInternalRequest } from "@naelao/http";
import { deleteBytesCas, putBytesCas } from "../script-engine/r2-cas.js";
import { traceClass } from "@naelao/tracing";

const SWEEP_INTERVAL_MS = 5 * 60 * 1000; // spec: "auto-release abandoned slots" via DO Alarms
const DEFAULT_TTL_MS = 30 * 60 * 1000; // a slot no one explicitly releases within 30m is stale
const MAX_SLOT_KEY_LENGTH = 512;
const MAX_HOLDER_ID_LENGTH = 128;
const FILE_LOCK_TTL_MS = 30_000;
const PROJECT_WORKSPACE_MIGRATION_TTL_MS = 10 * 60_000;
const MAX_OUTBOUND_PACER_DELAY_MS = 30_000;
export const SLOT_HOLD_TTL_MS = 15_000;
export const NODE_LEASE_TTL_MS = 15_000;

export interface ConcurrencyDOEnv {
  PLATFORM_SECRET?: string;
  SCRIPTS_R2?: R2Bucket;
  UNIFIED_WORKSPACE_ENABLED?: string;
}


/** How long past its expiry a reclaimable slot is left alone, in case renewal only stalled. */
const ABANDONED_SLOT_GRACE_MS = 60_000;
export class ConcurrencyDO extends DurableObject<ConcurrencyDOEnv> {
  private initialized = false;

  private ensureInit(): void {
    if (this.initialized) return;
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS slots (
        key         TEXT NOT NULL,
        holder_id   TEXT NOT NULL,
        acquired_at INTEGER NOT NULL,
        expires_at  INTEGER NOT NULL,
        PRIMARY KEY (key, holder_id)
      )
    `);
    this.ctx.storage.sql.exec(`CREATE INDEX IF NOT EXISTS idx_slots_key ON slots(key)`);
    this.ctx.storage.sql.exec(`CREATE INDEX IF NOT EXISTS idx_slots_expires ON slots(expires_at)`);
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS compute_admissions (
      holder_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('waiting','active')),
      global_limit INTEGER NOT NULL, tenant_limit INTEGER NOT NULL, requested_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL, fencing_token INTEGER NOT NULL DEFAULT 0,
      space_id TEXT NOT NULL DEFAULT '', project_id TEXT NOT NULL DEFAULT '', actor_id TEXT NOT NULL DEFAULT '', execution_id TEXT NOT NULL DEFAULT ''
    )`);
    for (const column of [
      "space_id TEXT NOT NULL DEFAULT ''", "project_id TEXT NOT NULL DEFAULT ''",
      "actor_id TEXT NOT NULL DEFAULT ''", "execution_id TEXT NOT NULL DEFAULT ''",
    ]) try { this.ctx.storage.sql.exec(`ALTER TABLE compute_admissions ADD COLUMN ${column}`); } catch { /* already present */ }
    this.ctx.storage.sql.exec(`CREATE INDEX IF NOT EXISTS idx_compute_admissions_state ON compute_admissions(state,requested_at)`);
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS compute_admission_fence (id INTEGER PRIMARY KEY CHECK(id=1), value INTEGER NOT NULL)`);
    this.ctx.storage.sql.exec(`INSERT OR IGNORE INTO compute_admission_fence(id,value) VALUES(1,0)`);
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS compute_admission_cursor (
      id INTEGER PRIMARY KEY CHECK(id=1), tenant_id TEXT NOT NULL, space_id TEXT NOT NULL,
      project_id TEXT NOT NULL, actor_id TEXT NOT NULL
    )`);
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS compute_admission_cancellations (
      tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, project_id TEXT NOT NULL, execution_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL, PRIMARY KEY(tenant_id,space_id,project_id,execution_id)
    )`);
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS compute_admission_expirations (
      tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, project_id TEXT NOT NULL, execution_id TEXT NOT NULL,
      actor_id TEXT NOT NULL, requested_at INTEGER NOT NULL, expired_at INTEGER NOT NULL, retain_until INTEGER NOT NULL,
      PRIMARY KEY(tenant_id,space_id,project_id,execution_id)
    )`);
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS compute_admission_rejections (
      tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, project_id TEXT NOT NULL, execution_id TEXT NOT NULL,
      actor_id TEXT NOT NULL, requested_at INTEGER NOT NULL, retain_until INTEGER NOT NULL,
      PRIMARY KEY(tenant_id,space_id,project_id,execution_id)
    )`);
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS locks (
      key TEXT PRIMARY KEY, holder_id TEXT NOT NULL, acquired_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
    )`);
    try { this.ctx.storage.sql.exec("ALTER TABLE locks ADD COLUMN fencing_token INTEGER NOT NULL DEFAULT 0"); } catch { /* already migrated */ }
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS lock_fences (key TEXT PRIMARY KEY, fencing_token INTEGER NOT NULL)");
    this.ctx.storage.sql.exec(`CREATE INDEX IF NOT EXISTS idx_locks_expires ON locks(expires_at)`);
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS outbound_pacers (
      domain TEXT PRIMARY KEY, next_release_at INTEGER NOT NULL
    )`);
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS appointment_slot_holds (
      slot_key TEXT PRIMARY KEY, holder_id TEXT NOT NULL, acquired_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL, confirmed INTEGER NOT NULL DEFAULT 0
    )`);
    this.ctx.storage.sql.exec(`CREATE INDEX IF NOT EXISTS idx_appointment_holds_expiry ON appointment_slot_holds(expires_at)`);
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS node_leases (
      resource_key TEXT NOT NULL, node_id TEXT NOT NULL, holder_type TEXT NOT NULL CHECK(holder_type IN ('HUMAN','AGENT')),
      holder_id TEXT NOT NULL, acquired_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
      PRIMARY KEY(resource_key,node_id)
    )`);
    this.ctx.storage.sql.exec("CREATE INDEX IF NOT EXISTS idx_node_leases_expiry ON node_leases(expires_at)");
    this.initialized = true;
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.body && request.method !== "GET" && request.method !== "HEAD") {
      try { request = new Request(request, { body: await readBoundedRequestBytes(request, 1024 * 1024) }); }
      catch (error) {
        if (error instanceof RequestBodyTooLargeError) return Response.json({ error_code: "request_body_too_large" }, { status: 413 });
        return Response.json({ error_code: "invalid_request_body" }, { status: 400 });
      }
    }
    this.ensureInit();
    // First-ever slot creation on a fresh DO instance schedules the sweep; subsequent calls
    // are no-ops (setAlarm is idempotent-by-overwrite, but we only need one recurring cadence).
    const existingAlarm = await this.ctx.storage.getAlarm();
    if (existingAlarm === null) await this.ctx.storage.setAlarm(Date.now() + SWEEP_INTERVAL_MS);

    const url = new URL(request.url);
    try {
      if (request.method === "POST" && url.pathname === "/acquire") {
        return this.handleAcquire(request);
      }
      if (request.method === "POST" && url.pathname === "/release") {
        return this.handleRelease(request);
      }
      if (request.method === "POST" && ["/compute-admission/request", "/compute-admission/release", "/compute-admission/cancel",
        "/compute-admission/list", "/compute-admission/cancel-execution"].includes(url.pathname))
        return this.computeAdmission(request, url.pathname.split("/").at(-1)!);
      if (request.method === "GET" && url.pathname === "/status") {
        const key = url.searchParams.get("key") ?? "";
        if (!key || key.length > MAX_SLOT_KEY_LENGTH) return Response.json({ error_code: "bad_request" }, { status: 400 });
        return this.handleStatus(key);
      }
      if (request.method === "POST" && (url.pathname === "/lock/acquire" || url.pathname === "/locks/acquire")) {
        return this.acquireLock(request);
      }
      if (request.method === "POST" && (url.pathname === "/lock/release" || url.pathname === "/locks/release")) {
        return this.releaseLock(request);
      }
      if (request.method === "POST" && url.pathname === "/locks/renew") return this.renewLock(request);
      if (request.method === "POST" && url.pathname === "/resource-queue/reconcile") return this.reconcileResourceQueue(request);
      if (request.method === "POST" && ["/resource-queue/request", "/resource-queue/release", "/resource-queue/renew", "/resource-queue/cancel"].includes(url.pathname)) {
        return this.resourceQueue(request, url.pathname.split("/").at(-1)!);
      }
      if (request.method === "POST" && url.pathname === "/workspace/publish") {
        const publish = () => this.publishWorkspaceMutation(request);
        return typeof this.ctx.blockConcurrencyWhile === "function"
          ? this.ctx.blockConcurrencyWhile(publish)
          : publish();
      }
      if (request.method === "POST" && url.pathname === "/node-leases/claim") return this.claimNodeLease(request);
      if (request.method === "POST" && url.pathname === "/node-leases/renew") return this.renewNodeLease(request);
      if (request.method === "POST" && url.pathname === "/node-leases/release") return this.releaseNodeLease(request);
      if (request.method === "GET" && url.pathname === "/node-leases/status") return this.nodeLeaseStatus(url);
      if (request.method === "POST" && url.pathname === "/outbound/pace") {
        let body: unknown;
        try { body = await request.json(); } catch { return Response.json({ error_code: "bad_request" }, { status: 400 }); }
        if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({ error_code: "bad_request" }, { status: 400 });
        const input = body as { domain?: unknown; maxPerSecond?: unknown };
        if (typeof input.domain !== "string" || (input.maxPerSecond !== undefined && typeof input.maxPerSecond !== "number")) return Response.json({ error_code: "bad_request" }, { status: 400 });
        try { return Response.json(await this.paceOutboundRequest({ domain: input.domain, ...(input.maxPerSecond === undefined ? {} : { maxPerSecond: input.maxPerSecond }) })); }
        catch (error) {
          if (error instanceof Error && error.message === "outbound_pacer_queue_full")
            return Response.json({ error_code: "pacer_queue_full" }, { status: 429 });
          return Response.json({ error_code: "bad_request" }, { status: 400 });
        }
      }
      if (request.method === "POST" && url.pathname === "/slot-holds/acquire") return this.acquireSlotHold(await request.json().catch(() => undefined));
      if (request.method === "POST" && url.pathname === "/slot-holds/confirm") return this.confirmSlotBooking(await request.json().catch(() => undefined));
      if (request.method === "POST" && url.pathname === "/slot-holds/release") return this.releaseSlotHold(await request.json().catch(() => undefined));
      return Response.json({ error_code: "not_found" }, { status: 404 });
    } catch (err) {
      return Response.json({ error_code: "internal_error", message: String(err) }, { status: 500 });
    }
  }

  /** HMAC-authorized reconciliation for a host-proven stopped or never-started worker. */
  private async reconcileResourceQueue(request: Request): Promise<Response> {
    const body = await request.json<{
      claims?: { tenantId?: unknown; spaceId?: unknown; workerId?: unknown; dispatchId?: unknown; resource?: unknown; holder?: unknown; reason?: unknown; issuedAt?: unknown };
      signature?: unknown;
    }>().catch(() => ({} as { claims?: { tenantId?: unknown; spaceId?: unknown; workerId?: unknown; dispatchId?: unknown; resource?: unknown; holder?: unknown; reason?: unknown; issuedAt?: unknown }; signature?: unknown }));
    const claims = body.claims;
    if (!claims || typeof claims.tenantId !== "string" || !claims.tenantId || typeof claims.spaceId !== "string" || !claims.spaceId ||
        typeof claims.workerId !== "string" || !claims.workerId || typeof claims.dispatchId !== "string" || !claims.dispatchId || typeof claims.resource !== "string" || !/^[A-Za-z0-9._:/-]{1,256}$/.test(claims.resource) ||
        typeof claims.holder !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(claims.holder) ||
        !["dispatch_not_started", "worker_terminal"].includes(String(claims.reason)) || !Number.isSafeInteger(claims.issuedAt) ||
        Math.abs(Date.now() - Number(claims.issuedAt)) > 30_000 || typeof body.signature !== "string" || !/^[a-f0-9]{64}$/.test(body.signature)) {
      return Response.json({ error_code: "bad_request" }, { status: 400 });
    }
    const secret = this.env.PLATFORM_SECRET;
    if (!secret) return Response.json({ error_code: "reconciliation_unavailable" }, { status: 503 });
    const digestHex = async (value: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))].map(byte => byte.toString(16).padStart(2, "0")).join("");
    const expectedResource = `worker-resource:${await digestHex(`${claims.tenantId}:${claims.spaceId}:_:worker.execution`)}`;
    const expectedHolder = await digestHex(`${claims.tenantId}:${claims.spaceId}:${claims.workerId}`);
    if (claims.resource !== expectedResource || claims.holder !== expectedHolder) return Response.json({ error_code: "forbidden" }, { status: 403 });
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const signature = Uint8Array.from(body.signature.match(/.{2}/g) ?? [], value => Number.parseInt(value, 16));
    const valid = await crypto.subtle.verify("HMAC", key, signature, new TextEncoder().encode(JSON.stringify(claims)));
    if (!valid) return Response.json({ error_code: "forbidden" }, { status: 403 });

    const reconciled = await this.ctx.storage.transaction(async tx => {
      type Lease = { holder: string; token: number; expiresAt: number };
      type Queue = { fence: number; capacity?: number; active?: Lease; activeLeases?: Lease[]; waiters: Array<{ holder: string; expiresAt: number; priority: number; enqueuedAt: number }> };
      const proofKey = `resource-queue-reconciliation-proof:${body.signature}`;
      if (await tx.get<number>(proofKey) !== undefined) return { reconciled: false, reason: "proof_replayed" };
      // Persist proof consumption even when the lease was already absent. Replaying a valid
      // signature must never remove a later lease acquired by the same stable worker identity.
      await tx.put(proofKey, Date.now());
      const storageKey = `resource-queue:${claims.resource}`;
      const state = await tx.get<Queue>(storageKey);
      if (!state) return { reconciled: false, reason: "lease_missing" };
      const leases = state.activeLeases ?? (state.active ? [state.active] : []);
      delete state.active;
      const index = leases.findIndex(lease => lease.holder === claims.holder);
      if (index < 0) return { reconciled: false, reason: "lease_missing" };
      leases.splice(index, 1);
      state.activeLeases = leases;
      const now = Date.now();
      state.waiters = state.waiters.filter(waiter => waiter.expiresAt > now && !leases.some(lease => lease.holder === waiter.holder));
      while (leases.length < (state.capacity ?? 1) && state.waiters.length) {
        state.waiters.sort((a, b) => (b.priority + Math.floor((now - b.enqueuedAt) / 30_000)) - (a.priority + Math.floor((now - a.enqueuedAt) / 30_000)) || a.enqueuedAt - b.enqueuedAt);
        const next = state.waiters.shift()!;
        leases.push({ holder: next.holder, token: ++state.fence, expiresAt: now + 30_000 });
      }
      await tx.put(storageKey, state);
      return { reconciled: true, released_token: true, promoted_waiters: leases.length };
    });
    return Response.json(reconciled);
  }

  /** FIFO admission primitive. Expired holders require reconciliation before the next grant. */
  private async resourceQueue(request: Request, action: string): Promise<Response> {
    const body = await request.json<{ resource?: unknown; holder?: unknown; token?: unknown; priority?: unknown; capacity?: unknown; reclaim_expired?: unknown }>().catch(() => ({} as { resource?: unknown; holder?: unknown; token?: unknown; priority?: unknown; capacity?: unknown; reclaim_expired?: unknown }));
    if (typeof body.resource !== "string" || !/^[A-Za-z0-9._:/-]{1,256}$/.test(body.resource) ||
        typeof body.holder !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(body.holder)
        || body.capacity !== undefined && (!Number.isSafeInteger(body.capacity) || (body.capacity as number) < 1 || (body.capacity as number) > 25)) return Response.json({ error_code: "bad_request" }, { status: 400 });
    const resource = body.resource, holder = body.holder;
    const storageKey = `resource-queue:${resource}`;
    const result = await this.ctx.storage.transaction(async tx => {
      type Lease = { holder: string; token: number; expiresAt: number };
      type Queue = { fence: number; capacity?: number; active?: Lease; activeLeases?: Lease[]; waiters: Array<{ holder: string; expiresAt: number; priority: number; enqueuedAt: number }> };
      const state = await tx.get<Queue>(storageKey) ?? { fence: 0, waiters: [] };
      const now = Date.now();
      const activeLeases = state.activeLeases ?? (state.active ? [state.active] : []);
      delete state.active;
      state.activeLeases = activeLeases;
      // A plain concurrency slot (no side effects to fence) whose worker stopped renewing is taken
      // back, so a worker that died (a deploy is enough) cannot block its Space for good.
      const reclaim = action === "request" && body.reclaim_expired === true;
      if (reclaim) for (let index = activeLeases.length - 1; index >= 0; index--) {
        if (activeLeases[index]!.expiresAt + ABANDONED_SLOT_GRACE_MS <= now) activeLeases.splice(index, 1);
      }
      const requestedCapacity = action === "request" && typeof body.capacity === "number" ? body.capacity : state.capacity ?? 1;
      if (state.capacity === undefined) state.capacity = activeLeases.length ? 1 : requestedCapacity;
      else if (action === "request" && !activeLeases.length && !state.waiters.length) state.capacity = requestedCapacity;
      else state.capacity = Math.min(state.capacity, requestedCapacity);
      state.waiters = state.waiters.filter(item => item.expiresAt > now && !activeLeases.some(active => active.holder === item.holder));
      if (action === "renew") {
        const active = activeLeases.find(item => item.holder === holder);
        if (!active || body.token !== active.token || active.expiresAt <= now) return { renewed: false, reconciliation_required: Boolean(active) };
        active.expiresAt = now + 30_000;
        await tx.put(storageKey, state);
        return { renewed: true, token: active.token, expiresAt: active.expiresAt };
      }
      if (action === "cancel") {
        if (activeLeases.some(item => item.holder === holder)) return { cancelled: false, active: true };
        const before = state.waiters.length;
        state.waiters = state.waiters.filter(item => item.holder !== holder);
        await tx.put(storageKey, state);
        return { cancelled: state.waiters.length < before };
      }
      if (action === "release") {
        const index = activeLeases.findIndex(item => item.holder === holder && body.token === item.token);
        if (index < 0) return { released: false };
        activeLeases.splice(index, 1);
      } else if (activeLeases.some(item => item.holder === holder)) {
        const active = activeLeases.find(item => item.holder === holder)!;
        return active.expiresAt > now ? { acquired: true, token: active.token, expiresAt: active.expiresAt } : { acquired: false, reconciliation_required: true };
      } else if (!state.waiters.some(item => item.holder === holder)) {
        if (state.waiters.length >= 100) return { acquired: false, queue_full: true };
        const priority = Number.isSafeInteger(body.priority) ? Math.max(-10, Math.min(10, body.priority as number)) : 0;
        state.waiters.push({ holder, expiresAt: now + 300_000, priority, enqueuedAt: now });
      } else {
        state.waiters.find(item => item.holder === holder)!.expiresAt = now + 300_000;
      }
      while (activeLeases.length < state.capacity && state.waiters.length) {
        state.waiters.sort((a, b) => (b.priority + Math.floor((now - b.enqueuedAt) / 30_000)) - (a.priority + Math.floor((now - a.enqueuedAt) / 30_000)) || a.enqueuedAt - b.enqueuedAt);
        const next = state.waiters.shift()!;
        activeLeases.push({ holder: next.holder, token: ++state.fence, expiresAt: now + 30_000 });
      }
      await tx.put(storageKey, state);
      if (action === "release") return { released: true };
      const active = activeLeases.find(item => item.holder === holder);
      if (active) return active.expiresAt > now ? { acquired: true, token: active.token, expiresAt: active.expiresAt } : { acquired: false, reconciliation_required: true };
      return { acquired: false, position: state.waiters.findIndex(item => item.holder === holder) + 1,
        reconciliation_required: !reclaim && activeLeases.some(item => item.expiresAt <= now), active: activeLeases.length, capacity: state.capacity };
    });
    return Response.json(result);
  }

  /** A persisted leaky bucket: reservations survive DO eviction and are serialized by the DO. */
  async paceOutboundRequest(input: { domain: string; maxPerSecond?: number }): Promise<{ releasedAt: number; delayedMs: number }> {
    this.ensureInit();
    let domain: string;
    if (typeof input.domain !== "string" || !input.domain || input.domain.length > 512
      || (input.maxPerSecond !== undefined && (!Number.isSafeInteger(input.maxPerSecond) || input.maxPerSecond < 1))) throw new Error("invalid_pacer_input");
    try {
      const parsed = new URL(input.domain.includes("://") ? input.domain : `https://${input.domain}`);
      if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || !parsed.hostname) throw new Error("invalid_domain");
      domain = parsed.hostname.toLowerCase();
    }
    catch { throw new Error("invalid_domain"); }
    // Five requests/second is a platform safety ceiling, not merely the default.  In
    // particular, do not let an untrusted connector raise the ceiling by passing 1000 here.
    const rate = Math.min(5, input.maxPerSecond ?? 5);
    const interval = Math.ceil(1_000 / rate);
    const now = Date.now();
    const rows = this.ctx.storage.sql.exec(`SELECT next_release_at FROM outbound_pacers WHERE domain = ?`, domain).toArray() as Array<{ next_release_at: number }>;
    const releasedAt = Math.max(now, rows[0]?.next_release_at ?? now);
    if (releasedAt - now > MAX_OUTBOUND_PACER_DELAY_MS) throw new Error("outbound_pacer_queue_full");
    this.ctx.storage.sql.exec(
      `INSERT INTO outbound_pacers (domain, next_release_at) VALUES (?, ?)
       ON CONFLICT(domain) DO UPDATE SET next_release_at=excluded.next_release_at`, domain, releasedAt + interval
    );
    const delayedMs = releasedAt - now;
    if (delayedMs > 0) await new Promise<void>((resolve) => setTimeout(resolve, delayedMs));
    return { releasedAt, delayedMs };
  }

  private async acquireLock(request: Request): Promise<Response> {
    let value: unknown;
    try { value = await request.json(); } catch { return Response.json({ error_code: "bad_request" }, { status: 400 }); }
    if (!value || typeof value !== "object" || Array.isArray(value)) return Response.json({ error_code: "bad_request" }, { status: 400 });
    const body = value as { key?: unknown; holderId?: unknown; holder_id?: unknown; ttlMs?: unknown; ttl_ms?: unknown };
    const key = body.key;
    const holderId = body.holderId ?? body.holder_id;
    const requestedTtl = body.ttlMs ?? body.ttl_ms ?? FILE_LOCK_TTL_MS;
    if (typeof key !== "string" || !key || key.length > MAX_SLOT_KEY_LENGTH
      || typeof holderId !== "string" || !holderId || holderId.length > MAX_HOLDER_ID_LENGTH
      || !Number.isSafeInteger(requestedTtl) || (requestedTtl as number) <= 0) return Response.json({ error_code: "bad_request" }, { status: 400 });
    // The project migration mutex may cover a bounded bulk import; ordinary file locks stay short.
    const ttlMs = Math.min(key.endsWith(":workspace-migration-barrier") ? PROJECT_WORKSPACE_MIGRATION_TTL_MS : FILE_LOCK_TTL_MS, requestedTtl as number);
    const now = Date.now();
    const rows = this.ctx.storage.sql.exec(`SELECT holder_id, expires_at, fencing_token FROM locks WHERE key = ?`, key).toArray() as Array<{ holder_id: string; expires_at: number; fencing_token?: number }>;
    const held = rows[0];
    if (held && held.expires_at > now && held.holder_id !== holderId) {
      return Response.json({ acquired: false, heldBy: held.holder_id, remainingMs: Math.max(0, held.expires_at - now) });
    }
    let fencingToken = held?.fencing_token ?? 0;
    if (!held || held.expires_at <= now || fencingToken < 1) {
      const next = this.ctx.storage.sql.exec("SELECT fencing_token FROM lock_fences WHERE key = ?", key).toArray() as Array<{ fencing_token: number }>;
      fencingToken = Math.max(next[0]?.fencing_token ?? 0, fencingToken) + 1;
      this.ctx.storage.sql.exec(`INSERT INTO lock_fences(key,fencing_token) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET fencing_token=excluded.fencing_token`, key, fencingToken);
    }
    const expiresAt = now + ttlMs;
    this.ctx.storage.sql.exec(
      `INSERT INTO locks (key, holder_id, acquired_at, expires_at, fencing_token) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET holder_id=excluded.holder_id, acquired_at=excluded.acquired_at, expires_at=excluded.expires_at, fencing_token=excluded.fencing_token`,
      key, holderId, now, expiresAt, fencingToken
    );
    await this.scheduleNextAlarm();
    return Response.json({ acquired: true, holderId, expiresAt, ttlMs, fencingToken });
  }

  private async renewLock(request: Request): Promise<Response> {
    let value: unknown;
    try { value = await request.json(); } catch { return Response.json({ error_code: "bad_request" }, { status: 400 }); }
    if (!value || typeof value !== "object" || Array.isArray(value)) return Response.json({ error_code: "bad_request" }, { status: 400 });
    const body = value as { key?: unknown; holderId?: unknown; fencingToken?: unknown; ttlMs?: unknown };
    const key = body.key; const holderId = body.holderId; const token = body.fencingToken;
    const requestedTtl = body.ttlMs ?? FILE_LOCK_TTL_MS;
    const now = Date.now();
    if (typeof key !== "string" || !key || key.length > MAX_SLOT_KEY_LENGTH
      || typeof holderId !== "string" || !holderId || holderId.length > MAX_HOLDER_ID_LENGTH
      || !Number.isSafeInteger(token) || (token as number) < 1
      || !Number.isSafeInteger(requestedTtl) || (requestedTtl as number) <= 0) return Response.json({ error_code: "bad_request" }, { status: 400 });
    const ttlMs = Math.min(key.endsWith(":workspace-migration-barrier") ? PROJECT_WORKSPACE_MIGRATION_TTL_MS : FILE_LOCK_TTL_MS, requestedTtl as number);
    const expiresAt = now + ttlMs;
    const result = this.ctx.storage.sql.exec("UPDATE locks SET expires_at=? WHERE key=? AND holder_id=? AND fencing_token=? AND expires_at>?", expiresAt, key, holderId, token, now);
    await this.scheduleNextAlarm();
    return result.rowsWritten ? Response.json({ renewed: true, expiresAt, ttlMs, fencingToken: token }) : Response.json({ renewed: false, error_code: "lease_lost" }, { status: 409 });
  }

  private async publishWorkspaceMutation(request: Request): Promise<Response> {
    let value: unknown;
    try { value = await request.json(); } catch { return Response.json({ error_code: "bad_request" }, { status: 400 }); }
    if (!value || typeof value !== "object" || Array.isArray(value)) return Response.json({ error_code: "bad_request" }, { status: 400 });
    const body = value as { key?: unknown; holderId?: unknown; fencingToken?: unknown; path?: unknown; operation?: unknown; expectedHash?: unknown; contentBase64?: unknown; metadata?: unknown; contentType?: unknown };
    const lockKey = body.key; const holderId = body.holderId;
    const path = body.path; const token = body.fencingToken;
    const hashValid = body.expectedHash === null || (typeof body.expectedHash === "string" && /^[a-f0-9]{64}$/.test(body.expectedHash));
    let metadataBytes = 0;
    const metadataValid = body.metadata === undefined || (!!body.metadata && typeof body.metadata === "object" && !Array.isArray(body.metadata)
      && Object.entries(body.metadata as Record<string, unknown>).length <= 20
      && Object.entries(body.metadata as Record<string, unknown>).every(([key, item]) => {
        if (!/^[A-Za-z0-9._-]{1,128}$/.test(key) || typeof item !== "string" || item.length > 1024) return false;
        metadataBytes += new TextEncoder().encode(key).byteLength + new TextEncoder().encode(item).byteLength;
        return metadataBytes <= 1500;
      }));
    if (typeof lockKey !== "string" || !lockKey || lockKey.length > MAX_SLOT_KEY_LENGTH
      || typeof holderId !== "string" || !holderId || holderId.length > MAX_HOLDER_ID_LENGTH
      || typeof path !== "string" || !path.startsWith("spaces/") || new TextEncoder().encode(path).byteLength > 1024
      || path.includes("\\") || path.split("/").some((part) => part === ".." || part === "")
      || !lockKey.endsWith(`workspace-file:${path}`)
      || !Number.isSafeInteger(token) || (token as number) < 1
      || (body.operation !== "write" && body.operation !== "delete")
      || !Object.prototype.hasOwnProperty.call(body, "expectedHash") || !hashValid || !metadataValid
      || (body.contentType !== undefined && (typeof body.contentType !== "string" || body.contentType.length > 255 || /[\r\n\0]/.test(body.contentType))))
      return Response.json({ error_code: "bad_request", message: "invalid workspace CAS request" }, { status: 400 });
    if (this.env.UNIFIED_WORKSPACE_ENABLED === "true" && /^spaces\/[^/]+\/projects\/[^/]+\/workspace\//.test(path))
      return Response.json({ error_code: "canonical_workspace_publication_required" }, { status: 409 });
    if (body.operation === "write" && (typeof body.contentBase64 !== "string" || body.contentBase64.length > 1024 * 1024
      || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(body.contentBase64)))
      return Response.json({ error_code: "bad_request", message: "invalid workspace content" }, { status: 400 });
    if (!this.env.SCRIPTS_R2) return Response.json({ error_code: "workspace_storage_unavailable" }, { status: 503 });
    const now = Date.now();
    const lease = this.ctx.storage.sql.exec("SELECT holder_id,expires_at,fencing_token FROM locks WHERE key=?", lockKey).toArray() as Array<{ holder_id: string; expires_at: number; fencing_token: number }>;
    if (lease[0]?.holder_id !== holderId || lease[0]?.fencing_token !== token || lease[0].expires_at <= now)
      return Response.json({ error_code: "lease_lost" }, { status: 409 });
    const current = await this.env.SCRIPTS_R2.head(path);
    const storedFence = Number(current?.customMetadata?.["fencingToken"] ?? 0);
    if (storedFence > token) return Response.json({ error_code: "stale_fencing_token" }, { status: 409 });
    try {
      const metadata = { ...(body.metadata as Record<string, string> | undefined), fencingToken: String(token) };
      if (body.operation === "delete") {
        const result = await deleteBytesCas(this.env.SCRIPTS_R2, path, body.expectedHash as string | null, metadata);
        return Response.json({ ...result, fencingToken: token });
      }
      const bytes = Uint8Array.from(atob(body.contentBase64 as string), (character) => character.charCodeAt(0));
      const result = await putBytesCas(this.env.SCRIPTS_R2, path, bytes, body.expectedHash as string | null, metadata, body.contentType ? { contentType: body.contentType as string } : undefined);
      return Response.json({ ...result, fencingToken: token });
    } catch {
      return Response.json({ error_code: "revision_conflict" }, { status: 409 });
    }
  }

  private async releaseLock(request: Request): Promise<Response> {
    let value: unknown;
    try { value = await request.json(); } catch { return Response.json({ error_code: "bad_request" }, { status: 400 }); }
    if (!value || typeof value !== "object" || Array.isArray(value)) return Response.json({ error_code: "bad_request" }, { status: 400 });
    const body = value as { key?: unknown; holderId?: unknown; holder_id?: unknown; fencingToken?: unknown };
    const key = body.key;
    const holderId = body.holderId ?? body.holder_id;
    const token = body.fencingToken;
    if (typeof key !== "string" || !key || key.length > MAX_SLOT_KEY_LENGTH
      || typeof holderId !== "string" || !holderId || holderId.length > MAX_HOLDER_ID_LENGTH
      || !Number.isSafeInteger(token) || (token as number) < 1) return Response.json({ error_code: "bad_request" }, { status: 400 });
    const before = this.ctx.storage.sql.exec(`SELECT holder_id,fencing_token FROM locks WHERE key = ?`, key).toArray() as Array<{ holder_id: string; fencing_token: number }>;
    this.ctx.storage.sql.exec(`DELETE FROM locks WHERE key = ? AND holder_id = ? AND fencing_token = ?`, key, holderId, token);
    await this.scheduleNextAlarm();
    return Response.json({ released: before[0]?.holder_id === holderId && before[0]?.fencing_token === token });
  }

  private parseNodeLease(body: unknown): { resourceKey: string; nodeId: string; holderId: string; holderType: "HUMAN" | "AGENT" } | undefined {
    if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
    const value = body as Record<string, unknown>;
    if (typeof value.resourceKey !== "string" || !/^[A-Za-z0-9._:/-]{1,256}$/.test(value.resourceKey) ||
        typeof value.nodeId !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(value.nodeId) ||
        typeof value.holderId !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(value.holderId) ||
        (value.holderType !== "HUMAN" && value.holderType !== "AGENT")) return undefined;
    return { resourceKey: value.resourceKey, nodeId: value.nodeId, holderId: value.holderId, holderType: value.holderType };
  }

  private async claimNodeLease(request: Request): Promise<Response> {
    const body = await request.json().catch(() => undefined);
    const lease = this.parseNodeLease(body);
    if (!lease) return Response.json({ error_code: "bad_request", message: "valid resourceKey, nodeId, holderId and holderType are required" }, { status: 400 });
    const now = Date.now();
    const current = this.ctx.storage.sql.exec("SELECT holder_type,holder_id,expires_at FROM node_leases WHERE resource_key=? AND node_id=?", lease.resourceKey, lease.nodeId).toArray() as Array<{ holder_type: "HUMAN" | "AGENT"; holder_id: string; expires_at: number }>;
    const held = current[0];
    if (held && held.expires_at > now && (held.holder_id !== lease.holderId || held.holder_type !== lease.holderType) && !(held.holder_type === "AGENT" && lease.holderType === "HUMAN")) {
      return Response.json({ acquired: false, heldBy: held.holder_id, holderType: held.holder_type, expiresAt: held.expires_at, remainingMs: held.expires_at - now }, { status: 409 });
    }
    const expiresAt = now + NODE_LEASE_TTL_MS;
    this.ctx.storage.sql.exec(`INSERT INTO node_leases(resource_key,node_id,holder_type,holder_id,acquired_at,expires_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(resource_key,node_id) DO UPDATE SET holder_type=excluded.holder_type,holder_id=excluded.holder_id,acquired_at=excluded.acquired_at,expires_at=excluded.expires_at`,
      lease.resourceKey, lease.nodeId, lease.holderType, lease.holderId, now, expiresAt);
    await this.scheduleNextAlarm();
    return Response.json({ acquired: true, ...lease, expiresAt, ttlMs: NODE_LEASE_TTL_MS });
  }

  private async renewNodeLease(request: Request): Promise<Response> {
    const body = await request.json().catch(() => undefined);
    const lease = this.parseNodeLease(body);
    if (!lease) return Response.json({ error_code: "bad_request" }, { status: 400 });
    const now = Date.now(); const expiresAt = now + NODE_LEASE_TTL_MS;
    const result = this.ctx.storage.sql.exec("UPDATE node_leases SET expires_at=? WHERE resource_key=? AND node_id=? AND holder_type=? AND holder_id=? AND expires_at>?", expiresAt, lease.resourceKey, lease.nodeId, lease.holderType, lease.holderId, now);
    await this.scheduleNextAlarm();
    return result.rowsWritten ? Response.json({ renewed: true, expiresAt, ttlMs: NODE_LEASE_TTL_MS }) : Response.json({ renewed: false, error_code: "lease_lost" }, { status: 409 });
  }

  private async releaseNodeLease(request: Request): Promise<Response> {
    const body = await request.json().catch(() => undefined);
    const lease = this.parseNodeLease(body);
    if (!lease) return Response.json({ error_code: "bad_request" }, { status: 400 });
    const result = this.ctx.storage.sql.exec("DELETE FROM node_leases WHERE resource_key=? AND node_id=? AND holder_type=? AND holder_id=?", lease.resourceKey, lease.nodeId, lease.holderType, lease.holderId);
    await this.scheduleNextAlarm();
    return Response.json({ released: result.rowsWritten > 0 });
  }

  private nodeLeaseStatus(url: URL): Response {
    const resourceKey = url.searchParams.get("resourceKey") ?? ""; const nodeId = url.searchParams.get("nodeId") ?? "";
    if (!/^[A-Za-z0-9._:/-]{1,256}$/.test(resourceKey) || !/^[A-Za-z0-9._:-]{1,128}$/.test(nodeId)) return Response.json({ error_code: "bad_request" }, { status: 400 });
    const row = (this.ctx.storage.sql.exec("SELECT holder_type,holder_id,expires_at FROM node_leases WHERE resource_key=? AND node_id=?", resourceKey, nodeId).toArray() as Array<{ holder_type: string; holder_id: string; expires_at: number }>)[0];
    if (!row || row.expires_at <= Date.now()) return Response.json({ active: false });
    return Response.json({ active: true, ...row, remainingMs: row.expires_at - Date.now() });
  }

  private async scheduleNextAlarm(): Promise<void> {
    const rows = this.ctx.storage.sql.exec(`SELECT MIN(expires_at) AS expires_at FROM (
      SELECT expires_at FROM slots UNION ALL
      SELECT expires_at FROM locks UNION ALL
      SELECT expires_at FROM appointment_slot_holds WHERE confirmed=0 UNION ALL
      SELECT expires_at FROM node_leases
    )`).toArray() as Array<{ expires_at: number | null }>;
    const next = rows[0]?.expires_at;
    // Cancellation is important for ephemeral slot-hold DOs: keeping a five-minute alarm
    // alive after an explicit release needlessly bills an otherwise idle object.  Durable
    // Object alarms are authoritative, so remove the alarm rather than replacing it with a
    // polling alarm when there is nothing left to expire.
    if (next == null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(next);
  }

  async acquireSlotHold(input: unknown): Promise<Response> {
    this.ensureInit();
    const body = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
    const holderId = body["holderId"] ?? body["holder_id"];
    const suppliedKey = body["slotKey"] ?? body["slot_key"];
    const calendarId = body["calendarId"] ?? body["calendar_id"];
    const slotIsoTime = body["slotIsoTime"] ?? body["slot_iso_time"];
    if (holderId !== undefined && (typeof holderId !== "string" || !holderId || holderId.length > MAX_HOLDER_ID_LENGTH)) return Response.json({ success: false, reason: "INVALID_SLOT_HOLD" }, { status: 400 });
    if (suppliedKey !== undefined && (typeof suppliedKey !== "string" || !suppliedKey || suppliedKey.length > MAX_SLOT_KEY_LENGTH)) return Response.json({ success: false, reason: "INVALID_SLOT_HOLD" }, { status: 400 });
    if ((calendarId !== undefined || slotIsoTime !== undefined) && (typeof calendarId !== "string" || !calendarId || calendarId.length > 256 || typeof slotIsoTime !== "string" || !slotIsoTime || slotIsoTime.length > 128 || !Number.isFinite(Date.parse(slotIsoTime)))) return Response.json({ success: false, reason: "INVALID_SLOT_HOLD" }, { status: 400 });
    const holderIdText = typeof holderId === "string" ? holderId : "";
    const suppliedKeyText = typeof suppliedKey === "string" ? suppliedKey : "";
    const calendarIdText = typeof calendarId === "string" ? calendarId : "";
    const slotIsoTimeText = typeof slotIsoTime === "string" ? slotIsoTime : "";
    const slotKey = suppliedKeyText || (calendarIdText && slotIsoTimeText ? `${calendarIdText}:${slotIsoTimeText}` : "");
    if (!slotKey || slotKey.length > MAX_SLOT_KEY_LENGTH || !holderIdText) return Response.json({ success: false, reason: "INVALID_SLOT_HOLD" }, { status: 400 });
    const now = Date.now();
    this.ctx.storage.sql.exec("DELETE FROM appointment_slot_holds WHERE confirmed=0 AND expires_at <= ?", now);
    const current = this.ctx.storage.sql.exec(
      "SELECT holder_id,expires_at,confirmed FROM appointment_slot_holds WHERE slot_key=?", slotKey
    ).toArray() as Array<{ holder_id: string; expires_at: number; confirmed: number }>;
    const held = current[0];
    if (held && held.holder_id !== holderId) return Response.json({
      success: false,
      reason: held.confirmed ? "SLOT_ALREADY_BOOKED" : "SLOT_TENTATIVELY_HELD",
      remainingSeconds: held.confirmed ? null : Math.max(1, Math.ceil((held.expires_at - now) / 1000)),
    });
    if (held?.confirmed) return Response.json({ success: true, confirmed: true, slotKey });
    // An idempotent retry by the same caller observes the original lease. It must not slide
    // the expiry forward: the mutex is a strict 15-second edge hold, not a renewable lock.
    if (held) return Response.json({
      success: true, slotKey, holderId, ttlMs: SLOT_HOLD_TTL_MS,
      expiresAt: held.expires_at,
      remainingSeconds: Math.max(1, Math.ceil((held.expires_at - now) / 1000)),
    });
    const expiresAt = now + SLOT_HOLD_TTL_MS;
    this.ctx.storage.sql.exec(
      `INSERT INTO appointment_slot_holds(slot_key,holder_id,acquired_at,expires_at,confirmed) VALUES(?,?,?,?,0)
       ON CONFLICT(slot_key) DO UPDATE SET holder_id=excluded.holder_id,acquired_at=excluded.acquired_at,expires_at=excluded.expires_at,confirmed=0`,
      slotKey, holderIdText, now, expiresAt);
    await this.scheduleNextAlarm();
    return Response.json({ success: true, slotKey, holderId: holderIdText, ttlMs: SLOT_HOLD_TTL_MS, expiresAt });
  }

  async confirmSlotBooking(input: unknown): Promise<Response> {
    this.ensureInit();
    const body = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
    const slotKey = body["slotKey"] ?? body["slot_key"];
    const holderId = body["holderId"] ?? body["holder_id"];
    if (typeof slotKey !== "string" || !slotKey || slotKey.length > MAX_SLOT_KEY_LENGTH || typeof holderId !== "string" || !holderId || holderId.length > MAX_HOLDER_ID_LENGTH) return Response.json({ success: false, reason: "INVALID_SLOT_HOLD" }, { status: 400 });
    const now = Date.now();
    const result = this.ctx.storage.sql.exec(
      "UPDATE appointment_slot_holds SET confirmed=1 WHERE slot_key=? AND holder_id=? AND confirmed=0 AND expires_at>?", slotKey, holderId, now);
    await this.scheduleNextAlarm();
    return Response.json(result.rowsWritten ? { success: true, confirmed: true, slotKey } : { success: false, reason: "SLOT_HOLD_NOT_OWNED" }, { status: result.rowsWritten ? 200 : 409 });
  }

  async releaseSlotHold(input: unknown): Promise<Response> {
    this.ensureInit();
    const body = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
    const slotKey = body["slotKey"] ?? body["slot_key"];
    const holderId = body["holderId"] ?? body["holder_id"];
    if (typeof slotKey !== "string" || !slotKey || slotKey.length > MAX_SLOT_KEY_LENGTH || typeof holderId !== "string" || !holderId || holderId.length > MAX_HOLDER_ID_LENGTH) return Response.json({ success: false, reason: "INVALID_SLOT_HOLD" }, { status: 400 });
    const result = this.ctx.storage.sql.exec(
      "DELETE FROM appointment_slot_holds WHERE slot_key=? AND holder_id=? AND confirmed=0", slotKey, holderId);
    await this.scheduleNextAlarm();
    return Response.json({ success: true, released: result.rowsWritten > 0 });
  }

  private async handleAcquire(request: Request): Promise<Response> {
    let value: unknown;
    try { value = await request.json(); } catch { return Response.json({ error_code: "bad_request" }, { status: 400 }); }
    if (!value || typeof value !== "object" || Array.isArray(value)) return Response.json({ error_code: "bad_request" }, { status: 400 });
    const body = value as { key?: unknown; holder_id?: unknown; limit?: unknown; ttl_ms?: unknown };
    const key = body.key;
    const holderId = body.holder_id;
    if (typeof key !== "string" || !key || key.length > MAX_SLOT_KEY_LENGTH
      || typeof holderId !== "string" || !holderId || holderId.length > MAX_HOLDER_ID_LENGTH) {
      return Response.json({ error_code: "bad_request", message: "key and holder_id must be bounded non-empty strings" }, { status: 400 });
    }
    if (body.limit !== undefined && (!Number.isSafeInteger(body.limit) || (body.limit as number) < 1)) {
      return Response.json({ error_code: "bad_request", message: "limit must be a positive integer" }, { status: 400 });
    }
    const limit = body.limit === undefined ? 3 : Math.min(body.limit as number, 100); // one key cannot be configured above 100 slots
    if (body.ttl_ms !== undefined && (!Number.isSafeInteger(body.ttl_ms) || (body.ttl_ms as number) <= 0)) {
      return Response.json({ error_code: "bad_request", message: "ttl_ms must be a positive integer" }, { status: 400 });
    }
    const ttlMs = body.ttl_ms === undefined ? DEFAULT_TTL_MS : Math.min(body.ttl_ms as number, DEFAULT_TTL_MS);

    const now = Date.now();
    // Sweep this key's own stale slots inline too — bounds worst-case staleness to one
    // acquire() call even between alarm ticks, without waiting on the alarm cadence.
    this.ctx.storage.sql.exec(`DELETE FROM slots WHERE key = ? AND expires_at < ?`, key, now);

    // Idempotent re-acquire: a holder that already has this key's slot just extends its TTL.
    const already = this.ctx.storage.sql.exec(`SELECT 1 FROM slots WHERE key = ? AND holder_id = ?`, key, holderId).toArray();
    if (already.length > 0) {
      this.ctx.storage.sql.exec(`UPDATE slots SET expires_at = ? WHERE key = ? AND holder_id = ?`, now + ttlMs, key, holderId);
      return Response.json({ granted: true, active: this.countActive(key) });
    }

    // No `await` between this COUNT and the INSERT below — atomic against concurrent acquire()
    // calls for the same key (DO's single-threaded execution model).
    const active = this.countActive(key);
    if (active >= limit) {
      return Response.json({ granted: false, active, limit });
    }
    this.ctx.storage.sql.exec(
      `INSERT INTO slots (key, holder_id, acquired_at, expires_at) VALUES (?, ?, ?, ?)`,
      key, holderId, now, now + ttlMs
    );
    return Response.json({ granted: true, active: active + 1, limit });
  }

  private async handleRelease(request: Request): Promise<Response> {
    let value: unknown;
    try { value = await request.json(); } catch { return Response.json({ error_code: "bad_request" }, { status: 400 }); }
    if (!value || typeof value !== "object" || Array.isArray(value)) return Response.json({ error_code: "bad_request" }, { status: 400 });
    const body = value as { key?: unknown; holder_id?: unknown };
    const key = body.key;
    const holderId = body.holder_id;
    if (typeof key !== "string" || !key || key.length > MAX_SLOT_KEY_LENGTH
      || typeof holderId !== "string" || !holderId || holderId.length > MAX_HOLDER_ID_LENGTH) return Response.json({ error_code: "bad_request" }, { status: 400 });
    this.ctx.storage.sql.exec(`DELETE FROM slots WHERE key = ? AND holder_id = ?`, key, holderId);
    return Response.json({ released: true });
  }

  /** Atomic global and tenant capacity admission. The queue stores no request payload or secret. */
  private async computeAdmission(request: Request, action: string): Promise<Response> {
    const body = await request.clone().json().catch(() => undefined) as { tenant_id?: unknown; holder_id?: unknown; global_limit?: unknown;
      tenant_limit?: unknown; ttl_ms?: unknown; fencing_token?: unknown; space_id?: unknown; project_id?: unknown; actor_id?: unknown;
      execution_id?: unknown } | undefined;
    if (!body || typeof body.tenant_id !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(body.tenant_id)
      || ["request", "release", "cancel"].includes(action) && (typeof body.holder_id !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(body.holder_id))
      || ["request", "list", "cancel-execution"].includes(action) && (typeof body.space_id !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(body.space_id)
        || typeof body.project_id !== "string" || body.project_id !== "" && !/^[A-Za-z0-9._:-]{1,160}$/.test(body.project_id))
      || action === "request" && (typeof body.actor_id !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(body.actor_id)
        || typeof body.execution_id !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(body.execution_id))
      || action === "cancel-execution" && (typeof body.execution_id !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(body.execution_id))
      || action === "request" && (![body.global_limit, body.tenant_limit, body.ttl_ms].every(Number.isSafeInteger)
        || Number(body.global_limit) < 1 || Number(body.global_limit) > 100 || Number(body.tenant_limit) < 1 || Number(body.tenant_limit) > 100
        || Number(body.ttl_ms) < 1_000 || Number(body.ttl_ms) > 10 * 60_000)
      || action === "release" && (!Number.isSafeInteger(body.fencing_token) || Number(body.fencing_token) < 1))
      return Response.json({ error_code: "bad_request" }, { status: 400 });
    const tenantId = body.tenant_id as string, holderId = typeof body.holder_id === "string" ? body.holder_id : "";
    if (!this.env.PLATFORM_SECRET || !await verifyInternalRequest(request, tenantId, this.env.PLATFORM_SECRET))
      return Response.json({ error_code: "forbidden" }, { status: 403 });
    const now = Date.now();
    this.expireComputeAdmissions(now);
    this.ctx.storage.sql.exec("DELETE FROM compute_admission_cancellations WHERE expires_at<=?", now);
    this.ctx.storage.sql.exec("DELETE FROM compute_admission_expirations WHERE retain_until<=?", now);
    this.ctx.storage.sql.exec("DELETE FROM compute_admission_rejections WHERE retain_until<=?", now);
    if (action === "list") return this.listComputeAdmissions(tenantId, String(body.space_id), String(body.project_id));
    if (action === "cancel-execution") return this.cancelComputeAdmission(tenantId, String(body.space_id), String(body.project_id), String(body.execution_id));
    if (action === "request") {
      const cancelled = this.ctx.storage.sql.exec("SELECT 1 FROM compute_admission_cancellations WHERE tenant_id=? AND space_id=? AND project_id=? AND execution_id=? AND expires_at>?",
        tenantId, String(body.space_id), String(body.project_id), String(body.execution_id), now).toArray().length > 0;
      if (cancelled) return Response.json({ status: "cancelled" });
    }
    const existing = this.ctx.storage.sql.exec("SELECT tenant_id,state,fencing_token,space_id,project_id,actor_id,execution_id FROM compute_admissions WHERE holder_id=?", holderId)
      .toArray()[0] as { tenant_id: string; state: string; fencing_token: number; space_id: string; project_id: string; actor_id: string; execution_id: string } | undefined;
    if (existing && existing.tenant_id !== tenantId) return Response.json({ error_code: "admission_scope_conflict" }, { status: 409 });
    if (existing && action === "request" && (existing.space_id !== body.space_id || existing.project_id !== body.project_id
      || existing.actor_id !== body.actor_id || existing.execution_id !== body.execution_id))
      return Response.json({ error_code: "admission_scope_conflict" }, { status: 409 });
    if (action === "cancel") {
      if (existing?.state === "active") return Response.json({ cancelled: false, active: true }, { status: 409 });
      const removed = this.ctx.storage.sql.exec("DELETE FROM compute_admissions WHERE holder_id=? AND tenant_id=? AND state='waiting'",
        holderId, tenantId).rowsWritten > 0;
      this.promoteComputeAdmissions(now);
      return Response.json({ cancelled: removed });
    }
    if (action === "release") {
      const removed = this.ctx.storage.sql.exec("DELETE FROM compute_admissions WHERE holder_id=? AND tenant_id=? AND state='active' AND fencing_token=?",
        holderId, tenantId, Number(body.fencing_token)).rowsWritten > 0;
      this.promoteComputeAdmissions(now);
      return Response.json({ released: removed });
    }
    const globalLimit = Number(body.global_limit), tenantLimit = Number(body.tenant_limit);
    if (existing?.state === "active") {
      this.ctx.storage.sql.exec("UPDATE compute_admissions SET global_limit=MIN(global_limit,?),tenant_limit=MIN(tenant_limit,?),expires_at=? WHERE holder_id=? AND tenant_id=?",
        globalLimit, tenantLimit, now + Number(body.ttl_ms), holderId, tenantId);
    } else if (!existing) {
      const globalWaiting = this.ctx.storage.sql.exec("SELECT COUNT(*) AS count FROM compute_admissions WHERE state='waiting'").toArray()[0] as { count: number };
      const tenantWaiting = this.ctx.storage.sql.exec("SELECT COUNT(*) AS count FROM compute_admissions WHERE state='waiting' AND tenant_id=?", tenantId).toArray()[0] as { count: number };
      if (globalWaiting.count >= 1000 || tenantWaiting.count >= 200) {
        this.ctx.storage.sql.exec(`INSERT OR IGNORE INTO compute_admission_rejections
          (tenant_id,space_id,project_id,execution_id,actor_id,requested_at,retain_until) VALUES(?,?,?,?,?,?,?)`,
          tenantId, String(body.space_id), String(body.project_id), String(body.execution_id), String(body.actor_id), now, now + 24 * 60 * 60 * 1000);
        this.ctx.storage.sql.exec(`DELETE FROM compute_admission_rejections WHERE rowid IN (
          SELECT rowid FROM compute_admission_rejections ORDER BY requested_at DESC LIMIT -1 OFFSET 2000
        )`);
        return Response.json({ status: "full", retry_after_ms: 5_000 });
      }
      this.ctx.storage.sql.exec("DELETE FROM compute_admission_expirations WHERE tenant_id=? AND space_id=? AND project_id=? AND execution_id=?",
        tenantId, String(body.space_id), String(body.project_id), String(body.execution_id));
      this.ctx.storage.sql.exec("DELETE FROM compute_admission_rejections WHERE tenant_id=? AND space_id=? AND project_id=? AND execution_id=?",
        tenantId, String(body.space_id), String(body.project_id), String(body.execution_id));
      this.ctx.storage.sql.exec("INSERT INTO compute_admissions(holder_id,tenant_id,state,global_limit,tenant_limit,requested_at,expires_at,fencing_token,space_id,project_id,actor_id,execution_id) VALUES(?,?,'waiting',?,?,?,?,0,?,?,?,?)",
        holderId, tenantId, globalLimit, tenantLimit, now, now + Number(body.ttl_ms), body.space_id, body.project_id, body.actor_id, body.execution_id);
    } else {
      this.ctx.storage.sql.exec("UPDATE compute_admissions SET global_limit=MIN(global_limit,?),tenant_limit=MIN(tenant_limit,?),expires_at=? WHERE holder_id=? AND tenant_id=? AND state='waiting'",
        globalLimit, tenantLimit, now + Number(body.ttl_ms), holderId, tenantId);
    }
    this.promoteComputeAdmissions(now);
    const admitted = this.ctx.storage.sql.exec("SELECT fencing_token FROM compute_admissions WHERE holder_id=? AND tenant_id=? AND state='active'",
      holderId, tenantId).toArray()[0] as { fencing_token: number } | undefined;
    if (admitted) return Response.json({ status: "admitted", fencing_token: admitted.fencing_token });
    const waiters = this.ctx.storage.sql.exec("SELECT holder_id FROM compute_admissions WHERE state='waiting' ORDER BY requested_at,holder_id")
      .toArray() as Array<{ holder_id: string }>;
    return Response.json({ status: "waiting", position: waiters.findIndex(row => row.holder_id === holderId) + 1 });
  }

  private listComputeAdmissions(tenantId: string, spaceId: string, projectId: string): Response {
    const active = this.ctx.storage.sql.exec("SELECT execution_id,actor_id,state,requested_at,expires_at FROM compute_admissions WHERE tenant_id=? AND space_id=? AND project_id=? AND state='active' ORDER BY requested_at DESC LIMIT 100",
      tenantId, spaceId, projectId).toArray() as Array<{ execution_id: string; actor_id: string; state: string; requested_at: number; expires_at: number }>;
    const waiters = this.ctx.storage.sql.exec("SELECT execution_id,actor_id,state,requested_at,expires_at FROM compute_admissions WHERE tenant_id=? AND space_id=? AND project_id=? AND state='waiting' ORDER BY requested_at LIMIT 200",
      tenantId, spaceId, projectId).toArray() as Array<{ execution_id: string; actor_id: string; state: string; requested_at: number; expires_at: number }>;
    const expired = this.ctx.storage.sql.exec("SELECT execution_id,actor_id,requested_at,expired_at AS expires_at FROM compute_admission_expirations WHERE tenant_id=? AND space_id=? AND project_id=? AND retain_until>? ORDER BY expired_at DESC LIMIT 100",
      tenantId, spaceId, projectId, Date.now()).toArray() as Array<{ execution_id: string; actor_id: string; requested_at: number; expires_at: number }>;
    const rejected = this.ctx.storage.sql.exec("SELECT execution_id,actor_id,requested_at,retain_until AS expires_at FROM compute_admission_rejections WHERE tenant_id=? AND space_id=? AND project_id=? AND retain_until>? ORDER BY requested_at DESC LIMIT 100",
      tenantId, spaceId, projectId, Date.now()).toArray() as Array<{ execution_id: string; actor_id: string; requested_at: number; expires_at: number }>;
    const positions = new Map(waiters.map((row, index) => [row.execution_id, index + 1]));
    return Response.json({ admissions: [...active, ...waiters].map(row => ({ execution_id: row.execution_id, actor_id: row.actor_id,
      status: row.state === "active" ? "capacity_reserved" : "waiting_for_capacity", requested_at: row.requested_at,
      expires_at: row.expires_at, ...(positions.has(row.execution_id) ? { queue_position: positions.get(row.execution_id) } : {}) })),
      expired: expired.map(row => ({ execution_id: row.execution_id, actor_id: row.actor_id, status: "admission_expired",
        requested_at: row.requested_at, expired_at: row.expires_at })),
      rejected: rejected.map(row => ({ execution_id: row.execution_id, actor_id: row.actor_id, status: "capacity_queue_full",
        requested_at: row.requested_at, expires_at: row.expires_at, retry_from_caller: true })) });
  }

  private expireComputeAdmissions(now: number): void {
    // A bounded status receipt lets an owner distinguish a timed-out waiter from a live one.
    // It contains no invocation payload and never authorizes a retry or dispatch.
    this.ctx.storage.sql.exec(`INSERT OR REPLACE INTO compute_admission_expirations
      (tenant_id,space_id,project_id,execution_id,actor_id,requested_at,expired_at,retain_until)
      SELECT tenant_id,space_id,project_id,execution_id,actor_id,requested_at,?,? FROM compute_admissions
      WHERE state='waiting' AND expires_at<=?`, now, now + 24 * 60 * 60 * 1000, now);
    this.ctx.storage.sql.exec("DELETE FROM compute_admissions WHERE expires_at<=?", now);
    this.ctx.storage.sql.exec("DELETE FROM compute_admission_expirations WHERE retain_until<=?", now);
    // Bound retained receipts globally even during a burst of queue expiry.
    this.ctx.storage.sql.exec(`DELETE FROM compute_admission_expirations WHERE rowid IN (
      SELECT rowid FROM compute_admission_expirations ORDER BY expired_at DESC LIMIT -1 OFFSET 2000
    )`);
  }

  private cancelComputeAdmission(tenantId: string, spaceId: string, projectId: string, executionId: string): Response {
    const row = this.ctx.storage.sql.exec("SELECT holder_id,state FROM compute_admissions WHERE tenant_id=? AND space_id=? AND project_id=? AND execution_id=?",
      tenantId, spaceId, projectId, executionId).toArray()[0] as { holder_id: string; state: string } | undefined;
    if (!row) return Response.json({ cancelled: false, already_finished: true });
    if (row.state !== "waiting") return Response.json({ error_code: "admission_already_dispatched" }, { status: 409 });
    this.ctx.storage.sql.exec("DELETE FROM compute_admissions WHERE holder_id=? AND tenant_id=? AND space_id=? AND project_id=? AND state='waiting'",
      row.holder_id, tenantId, spaceId, projectId);
    this.ctx.storage.sql.exec(`INSERT INTO compute_admission_cancellations(tenant_id,space_id,project_id,execution_id,expires_at)
      VALUES(?,?,?,?,?) ON CONFLICT(tenant_id,space_id,project_id,execution_id) DO UPDATE SET expires_at=excluded.expires_at`,
      tenantId, spaceId, projectId, executionId, Date.now() + 24 * 60 * 60 * 1000);
    this.promoteComputeAdmissions(Date.now());
    return Response.json({ cancelled: true, execution_id: executionId });
  }

  /** Round-robin tenant → Space → Project → actor; each identity remains FIFO within its turn. */
  private promoteComputeAdmissions(now: number): void {
    type Admission = { holder_id: string; tenant_id: string; space_id: string; project_id: string; actor_id: string;
      global_limit: number; tenant_limit: number; requested_at: number };
    const waiters = this.ctx.storage.sql.exec(`SELECT holder_id,tenant_id,space_id,project_id,actor_id,global_limit,tenant_limit,requested_at
      FROM compute_admissions WHERE state='waiting' AND expires_at>? ORDER BY requested_at,holder_id`, now).toArray() as Admission[];
    if (!waiters.length) return;
    const activeRows = this.ctx.storage.sql.exec("SELECT tenant_id,COUNT(*) AS count FROM compute_admissions WHERE state='active' GROUP BY tenant_id")
      .toArray() as Array<{ tenant_id: string; count: number }>;
    const tenantActive = new Map(activeRows.map(row => [row.tenant_id, row.count]));
    let globalActive = activeRows.reduce((count, row) => count + row.count, 0);
    const cursorRow = this.ctx.storage.sql.exec("SELECT tenant_id,space_id,project_id,actor_id FROM compute_admission_cursor WHERE id=1")
      .toArray()[0] as { tenant_id: string; space_id: string; project_id: string; actor_id: string } | undefined;
    let cursor = cursorRow;

    while (true) {
      const eligible = waiters.filter(row => globalActive < row.global_limit && (tenantActive.get(row.tenant_id) ?? 0) < row.tenant_limit);
      if (!eligible.length) return;
      const tenants = [...new Set(eligible.map(row => row.tenant_id))].sort();
      const tenantId = this.nextAfterOrFirst(tenants, cursor?.tenant_id);
      const inTenant = eligible.filter(row => row.tenant_id === tenantId);
      const spaces = [...new Set(inTenant.map(row => row.space_id))].sort();
      const spaceId = this.nextAfterOrFirst(spaces, cursor?.tenant_id === tenantId ? cursor.space_id : undefined);
      const inSpace = inTenant.filter(row => row.space_id === spaceId);
      const projects = [...new Set(inSpace.map(row => row.project_id))].sort();
      const projectId = this.nextAfterOrFirst(projects,
        cursor?.tenant_id === tenantId && cursor.space_id === spaceId ? cursor.project_id : undefined);
      const inProject = inSpace.filter(row => row.project_id === projectId);
      const actors = [...new Set(inProject.map(row => row.actor_id))].sort();
      const actorId = this.nextAfterOrFirst(actors, cursor?.tenant_id === tenantId && cursor.space_id === spaceId
        && cursor.project_id === projectId ? cursor.actor_id : undefined);
      const waiter = inProject.filter(row => row.actor_id === actorId).sort((a, b) => a.requested_at - b.requested_at || a.holder_id.localeCompare(b.holder_id))[0]!;

      this.ctx.storage.sql.exec("UPDATE compute_admission_fence SET value=value+1 WHERE id=1");
      const fence = this.ctx.storage.sql.exec("SELECT value FROM compute_admission_fence WHERE id=1").toArray()[0] as { value: number };
      this.ctx.storage.sql.exec("UPDATE compute_admissions SET state='active',fencing_token=? WHERE holder_id=? AND state='waiting'", fence.value, waiter.holder_id);
      waiters.splice(waiters.indexOf(waiter), 1);
      globalActive++;
      tenantActive.set(tenantId, (tenantActive.get(tenantId) ?? 0) + 1);
      cursor = { tenant_id: tenantId, space_id: spaceId, project_id: projectId, actor_id: actorId };
      this.ctx.storage.sql.exec(`INSERT INTO compute_admission_cursor(id,tenant_id,space_id,project_id,actor_id) VALUES(1,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET tenant_id=excluded.tenant_id,space_id=excluded.space_id,project_id=excluded.project_id,actor_id=excluded.actor_id`,
        tenantId, spaceId, projectId, actorId);
    }
  }

  private nextAfterOrFirst(values: string[], prior?: string): string {
    return values.find(value => value > (prior ?? "\uffff")) ?? values[0]!;
  }

  private handleStatus(key: string): Response {
    return Response.json({ key, active: this.countActive(key) });
  }

  private countActive(key: string): number {
    const rows = this.ctx.storage.sql.exec(`SELECT COUNT(*) AS c FROM slots WHERE key = ? AND expires_at > ?`, key, Date.now()).toArray() as Array<{ c: number }>;
    return rows[0]?.c ?? 0;
  }

  // Deadlock fix: reclaim any slot whose TTL lapsed without an explicit release (holder
  // crashed, was evicted, or simply never called back) — spec gap "ConcurrencyDO — Deadlock
  // Scenario" closed.
  override async alarm(): Promise<void> {
    this.ensureInit();
    this.ctx.storage.sql.exec(`DELETE FROM slots WHERE expires_at < ?`, Date.now());
    this.ctx.storage.sql.exec(`DELETE FROM locks WHERE expires_at <= ?`, Date.now());
    this.ctx.storage.sql.exec(`DELETE FROM appointment_slot_holds WHERE confirmed=0 AND expires_at <= ?`, Date.now());
    this.ctx.storage.sql.exec(`DELETE FROM node_leases WHERE expires_at <= ?`, Date.now());
    this.expireComputeAdmissions(Date.now());
    this.promoteComputeAdmissions(Date.now());
    await this.scheduleNextAlarm();
  }
}
traceClass(ConcurrencyDO);
