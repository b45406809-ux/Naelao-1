import { DurableObject } from "cloudflare:workers";
import { assertExecutionPlanResources, executionProfileCreditsPerHour, getExecutionLimits, payerTier } from "@naelao/entitlements";
import { mintInternalToken, signInternalRequest, verifyInternalRequest } from "@naelao/http";
import { isSpaceNetworkEgressDenied } from "@naelao/security";
import { traced, traceClass } from "@naelao/tracing";
import type { Env } from "../env.js";
import { finalizeWorkflowBudget, reserveWorkflowBudget } from "../workflows/report-infra-usage.js";

/** One cloud desktop per Project, apart from the Project's command computer. Nothing on it survives a stop. */
export const DESKTOP_PROFILE = "standard-2" as const;
const SIZE = { cpuCores: 1, memoryMb: 6144 };
const IDLE_MS = 5 * 60_000;
const MAX_SESSION_MS = 60 * 60_000;
const CHECK_MS = 20_000;
/** The shared capacity list keeps an entry at most this long, so a running computer renews its own. */
const ADMISSION_MS = 10 * 60_000;
const PORT = 8080;

export interface DesktopScope { tenantId: string; spaceId: string; projectId: string }
export interface DesktopCall extends DesktopScope {
  /** Who is asking. A bot's input is refused while a person holds the controls. */
  by: "person" | "bot";
  userId: string;
  input?: Record<string, unknown>;
  /** An input nobody was asked about: the desktop looks again and refuses it if it is not harmless. */
  ifSafe?: boolean;
  control?: "take" | "give";
}
interface Session { scope: DesktopScope; userId?: string; reservationId: string; startedAt: number; lastUsedAt: number; holder?: string | undefined; fencingToken?: number | undefined;
  /** Set once the screen answers; a computer that never started is not charged. */
  readyAt?: number | undefined; endedAt?: number | undefined; deadlineAt: number; settledAt?: number | undefined; capacityReleasedAt?: number | undefined;
  admittedAt?: number | undefined }
export interface DesktopContainer {
  running: boolean;
  images?: Record<string, string>;
  start(options: { enableInternet: boolean; image?: string; instance?: string }): void;
  destroy(): Promise<void>;
  getTcpPort(port: number): { fetch(request: Request | string, init?: RequestInit): Promise<Response> };
  interceptAllOutboundHttp(binding: unknown): Promise<void>;
  interceptOutboundHttps(host: string, binding: unknown): Promise<void>;
  setInactivityTimeout(durationMs: number): Promise<void>;
}

const reply = (body: Record<string, unknown>, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

export class CloudDesktopDO extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // A restarted object (a deploy) has forgotten the timeout.
    if (this.desktop?.running) void this.keepRunning(this.desktop);
  }
  /** Without this the platform stops the computer soon after this object goes quiet, between two of its checks. */
  private keepRunning(container: DesktopContainer): Promise<void> {
    return container.setInactivityTimeout(IDLE_MS + 60_000);
  }
  // One request at a time: a start, an input and a stop must not interleave.
  private tail: Promise<unknown> = Promise.resolve();
  private serialized<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.then(work, work);
    this.tail = next.catch(() => undefined);
    return next;
  }
  private get desktop(): DesktopContainer | undefined { return (this.ctx as unknown as { container?: DesktopContainer }).container; }
  private async getSession(): Promise<Session | undefined> {
    const session = await this.ctx.storage.get<Session>("session");
    if (!session) return undefined;
    // Bound pre-upgrade sessions by their already reserved one-hour window.
    return Number.isSafeInteger(session.deadlineAt) && session.deadlineAt > 0
      ? session : { ...session, deadlineAt: session.startedAt + MAX_SESSION_MS };
  }

  override async fetch(request: Request): Promise<Response> {
    const call = await request.clone().json<DesktopCall>().catch(() => null);
    if (!call?.tenantId || !call.spaceId || !call.projectId || !call.userId || !this.env.PLATFORM_SECRET
      || !await verifyInternalRequest(request, call.tenantId, this.env.PLATFORM_SECRET)) return reply({ ok: false, error: "desktop_scope_denied" }, 403);
    const path = new URL(request.url).pathname;
    return this.serialized(async () => {
      const owner = JSON.stringify([call.tenantId, call.spaceId, call.projectId]);
      const known = await this.ctx.storage.get<string>("owner");
      if (known && known !== owner) return reply({ ok: false, error: "desktop_owner_mismatch" }, 403);
      await this.ctx.storage.put("owner", owner);
      try {
        if (path === "/status") {
          const session = await this.getSession();
          if (session && await this.mustStop(session)) await this.stop();
          return reply({ ok: true, ...await this.status() });
        }
        if (path === "/stop") { await this.stop(); return reply({ ok: true, on: false }); }
        if (path === "/start") { await this.start(call); return reply({ ok: true, ...await this.status() }); }
        if (path === "/control") return await this.control(call);
        if (path === "/screen") return await this.screen(call);
        if (path === "/inspect") return await this.inspect(call);
        return reply({ ok: false, error: "not_found" }, 404);
      } catch (error) {
        const code = error instanceof Error && /^desktop_[a-z_]+$/.test(error.message) ? error.message : "desktop_unavailable";
        if (code === "desktop_unavailable") console.error("cloud_desktop_failed");
        return reply({ ok: false, error: code }, 409);
      }
    });
  }

  private async status() {
    const session = await this.getSession();
    const on = Boolean(session && this.desktop?.running);
    return { on, ...(on ? { since: session!.startedAt, held_by: session!.holder ?? null, credits_per_hour: Math.ceil(executionProfileCreditsPerHour(DESKTOP_PROFILE)) } : {}) };
  }

  private async control(call: DesktopCall): Promise<Response> {
    if (call.by !== "person") return reply({ ok: false, error: "desktop_scope_denied" }, 403);
    const session = await this.getSession();
    if (session && await this.mustStop(session)) { await this.stop(); return reply({ ok: false, error: "desktop_off" }, 409); }
    if (!session || !this.desktop?.running) return reply({ ok: false, error: "desktop_off" }, 409);
    // A person always wins: taking control replaces whoever held it. Only the holder gives it back.
    if (call.control === "take") session.holder = call.userId;
    else if (session.holder === call.userId) delete session.holder;
    session.lastUsedAt = Date.now();
    await this.ctx.storage.put("session", session);
    return reply({ ok: true, ...await this.status() });
  }

  private async screen(call: DesktopCall): Promise<Response> {
    // Watching never turns it on; a bot's first look does.
    if (!this.desktop?.running && (call.by !== "bot" || call.input)) return reply({ ok: false, error: "desktop_off" }, 409);
    if (!this.desktop?.running) await this.start(call);
    const session = (await this.getSession())!;
    if (await this.mustStop(session)) { await this.stop(); return reply({ ok: false, error: "desktop_off" }, 409); }
    if (call.by === "bot" && session.holder) return reply({ ok: false, error: "desktop_person_has_control" }, 409);
    if (call.by === "person" && call.input && session.holder !== call.userId) return reply({ ok: false, error: "desktop_take_control_first" }, 409);
    session.lastUsedAt = Date.now();
    await this.ctx.storage.put("session", session);
    const remainingMs = session.deadlineAt - Date.now();
    if (remainingMs <= 0) { await this.stop(); return reply({ ok: false, error: "desktop_off" }, 409); }
    let response: Response;
    try {
      response = await this.desktop!.getTcpPort(PORT).fetch("http://desktop/screen", { method: "POST",
        headers: { "content-type": "application/json", host: "desktop" }, body: JSON.stringify(call.input ? { input: call.input, ...(call.ifSafe ? { if_safe: true } : {}) } : {}),
        signal: AbortSignal.timeout(Math.min(25_000, remainingMs)) });
    } finally {
      // The DO owns this absolute deadline. A client disconnect or a long screen operation cannot extend it.
      if (Date.now() >= session.deadlineAt) await this.stop();
    }
    return new Response(response.body, { status: response.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  }

  /** Would this input only look around? Asked before deciding whether a person has to approve it. */
  private async inspect(call: DesktopCall): Promise<Response> {
    const session = await this.getSession();
    if (call.by !== "bot" || !session || session.holder || !this.desktop?.running) return reply({ ok: true, safe: false });
    const response = await this.desktop.getTcpPort(PORT).fetch("http://desktop/inspect", { method: "POST",
      headers: { "content-type": "application/json", host: "desktop" }, body: JSON.stringify({ input: call.input }), signal: AbortSignal.timeout(10_000) });
    return new Response(response.body, { status: response.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  }

  private async start(call: DesktopCall): Promise<void> {
    const container = this.desktop, env = this.env;
    if (env.CLOUD_DESKTOP_ENABLED !== "true" || !container?.images?.base) throw new Error("desktop_not_available");
    const existing = await this.getSession();
    if (existing && container.running && existing.endedAt === undefined) return;
    if (existing) await this.stop(); // It died on its own: settle that session before a new one.
    const scope = { tenantId: call.tenantId, spaceId: call.spaceId, projectId: call.projectId };
    if (!env.PLATFORM_DB) throw new Error("desktop_not_available");
    const tier = await payerTier(env.PLATFORM_DB, scope.tenantId, { userId: call.userId, spaceId: scope.spaceId });
    try { assertExecutionPlanResources(tier, SIZE); } catch { throw new Error("desktop_plan_required"); }
    if (!await this.spaceAllows(scope)) throw new Error("desktop_network_off");
    const now = Date.now();
    const session: Session = { scope, userId: call.userId, reservationId: "desktop:" + crypto.randomUUID(), startedAt: now, lastUsedAt: now,
      deadlineAt: now + MAX_SESSION_MS };
    // Saved first, with the alarm, so that whatever happens next is settled and released.
    await this.ctx.storage.put("session", session);
    await this.ctx.storage.setAlarm(now + CHECK_MS);
    try {
      session.fencingToken = await this.admission("request", session, getExecutionLimits(tier).concurrency, call.userId);
      session.admittedAt = Date.now();
      await this.ctx.storage.put("session", session);
      await reserveWorkflowBudget(env, scope.tenantId, scope.spaceId, session.reservationId, `desktop:${scope.spaceId}:${scope.projectId}`,
        Math.ceil(executionProfileCreditsPerHour(DESKTOP_PROFILE) * MAX_SESSION_MS / 3_600_000), session.deadlineAt + IDLE_MS,
        { projectId: scope.projectId, runtimeTier: 5, originatorUserId: call.userId }).catch((error: unknown) => {
        throw error instanceof Error && error.message.endsWith("(402)") ? new Error("desktop_no_credits") : error;
      });
      const egress = (this.ctx as unknown as { exports?: { DesktopEgress?: (options: { props: Record<string, never> }) => unknown } }).exports?.DesktopEgress?.({ props: {} });
      if (!egress) throw new Error("desktop_not_available");
      // No direct internet: every web request goes through DesktopEgress, and nothing else leaves at all.
      await container.interceptAllOutboundHttp(egress);
      await container.interceptOutboundHttps("*", egress);
      container.start({ enableInternet: false, image: container.images.base, instance: DESKTOP_PROFILE });
      await this.keepRunning(container);
      await this.ready(container);
      if (Date.now() >= session.deadlineAt) throw new Error("desktop_deadline_exceeded");
      session.readyAt = Date.now();
      await this.ctx.storage.put("session", session);
      await this.ctx.storage.setAlarm(Math.min(Date.now() + CHECK_MS, session.deadlineAt));
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  private async ready(container: DesktopContainer): Promise<void> {
    for (let attempt = 0; attempt < 120; attempt++) {
      const health = await container.getTcpPort(PORT).fetch("http://desktop/health", { headers: { host: "desktop" }, signal: AbortSignal.timeout(2000) }).catch(() => null);
      if (health?.ok) return;
      await new Promise(done => setTimeout(done, 500));
    }
    throw new Error("desktop_start_timeout");
  }

  private async stop(): Promise<void> {
    let session = await this.getSession();
    if (!session) return;
    // Persist the stop fence before provider I/O. Retries settle the same bounded interval.
    session.endedAt ??= Date.now();
    await this.ctx.storage.put("session", session);
    // Destroying it is also the wipe: its disk goes with it, and no snapshot is ever taken.
    if (this.desktop?.running) {
      await this.desktop.destroy();
      if (this.desktop.running) throw new Error("desktop_stop_pending");
    }
    const used = Math.min(MAX_SESSION_MS, Math.max(0, session.endedAt - session.startedAt));
    if (session.settledAt === undefined) {
      if (session.readyAt === undefined) await finalizeWorkflowBudget(this.env, session.scope.tenantId, session.reservationId, "release");
      else await finalizeWorkflowBudget(this.env, session.scope.tenantId, session.reservationId, "settle",
        Math.ceil(executionProfileCreditsPerHour(DESKTOP_PROFILE) * used / 3_600_000));
      session.settledAt = Date.now();
      await this.ctx.storage.put("session", session);
    }
    if (session.fencingToken && session.capacityReleasedAt === undefined) {
      await this.admission("release", session);
      session.capacityReleasedAt = Date.now();
      await this.ctx.storage.put("session", session);
    }
    await this.ctx.storage.delete("session");
    await this.ctx.storage.deleteAlarm();
  }

  private async spaceAllows(scope: DesktopScope): Promise<boolean> {
    const db = this.env.PLATFORM_DB;
    if (!db || await isSpaceNetworkEgressDenied(db, scope.spaceId)) return false;
    return Boolean(await db.prepare(`SELECT s.id FROM spaces s WHERE s.id = ? AND s.tenant_id = ? AND s.status = 'active'
      AND EXISTS (SELECT 1 FROM orgs o WHERE o.id = s.tenant_id AND o.status = 'active')`).bind(scope.spaceId, scope.tenantId).first());
  }

  private async mustStop(session: Session): Promise<boolean> {
    const now = Date.now();
    return session.endedAt !== undefined || !this.desktop?.running || now - session.lastUsedAt >= IDLE_MS
      || now >= session.deadlineAt || !await this.spaceAllows(session.scope);
  }

  override async alarm(): Promise<void> {
    await this.serialized(async () => {
      const session = await this.getSession();
      if (!session) return;
      // A failed settle or release throws, and the platform retries the alarm.
      if (await this.mustStop(session)) return this.stop();
      if (Date.now() - (session.admittedAt ?? 0) >= ADMISSION_MS / 2) {
        await this.admission("request", session, getExecutionLimits(await payerTier(this.env.PLATFORM_DB!, session.scope.tenantId, { userId: session.userId, spaceId: session.scope.spaceId })).concurrency, session.userId);
        session.admittedAt = Date.now();
        await this.ctx.storage.put("session", session);
      }
      await this.ctx.storage.setAlarm(Math.min(Date.now() + CHECK_MS, session.deadlineAt));
    });
  }

  /** The same shared limit on running computers as the command computers. */
  private async admission(action: "request" | "release", session: Session, tenantLimit?: number, actorId?: string): Promise<number | undefined> {
    const env = this.env, { tenantId, spaceId, projectId } = session.scope;
    if (!env.CONCURRENCY_DO) throw new Error("desktop_not_available");
    const stub = env.CONCURRENCY_DO.get(env.CONCURRENCY_DO.idFromName("dynamic-container-capacity"));
    const response = await traced(stub).fetch(await signInternalRequest(new Request("http://concurrency/compute-admission/" + action, { method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": tenantId, "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, tenantId) },
      body: JSON.stringify({ tenant_id: tenantId, holder_id: session.reservationId,
        ...(action === "request" ? { global_limit: Number(env.DYNAMIC_CONTAINER_MAX_INSTANCES ?? "5"), tenant_limit: tenantLimit, ttl_ms: ADMISSION_MS,
          space_id: spaceId, project_id: projectId, actor_id: actorId, execution_id: session.reservationId } : {}),
        ...(action === "release" ? { fencing_token: session.fencingToken } : {}) }), signal: AbortSignal.timeout(5000) }), env.PLATFORM_SECRET));
    if (!response.ok) throw new Error("desktop_unavailable");
    const body = await response.json<{ status?: string; fencing_token?: number }>();
    if (action === "request" && (body.status !== "admitted" || !Number.isSafeInteger(body.fencing_token))) throw new Error("desktop_all_in_use");
    return body.fencing_token;
  }
}
traceClass(CloudDesktopDO);

export async function callCloudDesktop(env: Pick<Env, "CLOUD_DESKTOP" | "PLATFORM_SECRET">, path: "/status" | "/start" | "/stop" | "/control" | "/screen" | "/inspect", call: DesktopCall): Promise<Response> {
  if (!env.CLOUD_DESKTOP) return reply({ ok: false, error: "desktop_not_available" }, 409);
  const stub = env.CLOUD_DESKTOP.get(env.CLOUD_DESKTOP.idFromName(JSON.stringify([call.tenantId, call.spaceId, call.projectId])));
  return traced(stub).fetch(await signInternalRequest(new Request("http://desktop-do" + path, { method: "POST",
    headers: { "content-type": "application/json", "x-naelao-tenant-id": call.tenantId, "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, call.tenantId) },
    body: JSON.stringify(call) }), env.PLATFORM_SECRET));
}
