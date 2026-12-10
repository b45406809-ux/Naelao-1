import { STAGING_CONTAINER_SPACE, STAGING_CONTAINER_PROJECT } from "@naelao/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { DynamicSandboxDO } from "./DynamicSandboxDO.js";
import { assertDynamicPlan, dynamicCreditsPerHour, selectDynamicProfile } from "../script-engine/dynamic-containers.js";
import { buildCodeRunner } from "../script-engine/code-runner.js";
import { BASH_HARNESS } from "../script-engine/prebuilt/code-exec.js";
import { sidecarKey } from "../script-engine/container-policy.js";
import { sandboxInstanceName, workspaceBranchScope } from "../script-engine/sandbox-routing.js";

const image = `registry.cloudflare.com/${"1".repeat(32)}/tools@sha256:${"a".repeat(64)}`;
const projectProfileImage = `registry.cloudflare.com/${"2".repeat(32)}/media-documents@sha256:${"b".repeat(64)}`;
async function sha256(value: string): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))].map(v => v.toString(16).padStart(2,"0")).join("");
}
function capacityService() {
  const held = new Map<string, Map<string, number>>();
  const admissions = new Map<string, { tenant: string; state: "waiting" | "active"; globalLimit: number; tenantLimit: number; expiresAt: number; enqueuedAt: number; token?: number }>();
  const calls: string[] = [];
  let fullNextRequest = false;
  return { held, calls, namespace: { idFromName: (v: string) => v, get: () => ({ fetch: async (request: Request) => {
    const path = new URL(request.url).pathname;
    const { tenant_id: tenant, holder_id: holder, global_limit: globalLimit, tenant_limit: tenantLimit, ttl_ms: ttl, fencing_token: token } = await request.json() as any;
    calls.push(path);
    for (const slots of held.values()) for (const [id, until] of slots) if (until <= Date.now()) slots.delete(id);
    const global = held.get("global") ?? new Map<string, number>(); held.set("global", global);
    const tenantSlots = held.get("tenant:" + tenant) ?? new Map<string, number>(); held.set("tenant:" + tenant, tenantSlots);
    const promote = () => {
      const waiting = [...admissions.entries()].filter(([, item]) => item.state === "waiting").sort((a, b) => a[1].enqueuedAt - b[1].enqueuedAt);
      for (const [id, item] of waiting) {
        const tenantActive = held.get("tenant:" + item.tenant) ?? new Map<string, number>();
        if (global.size >= item.globalLimit || tenantActive.size >= item.tenantLimit) continue;
        item.state = "active"; item.token = (item.token ?? 0) + 1;
        global.set(id, item.expiresAt); tenantActive.set(id, item.expiresAt); held.set("tenant:" + item.tenant, tenantActive);
      }
    };
    if (path.endsWith("/request")) {
      if (fullNextRequest) { fullNextRequest = false; return Response.json({ status: "full", retry_after_ms: 5_000 }); }
      let item = admissions.get(holder);
      if (item && item.tenant !== tenant) return Response.json({ error_code: "admission_scope_conflict" }, { status: 409 });
      if (!item) { item = { tenant, state: "waiting", globalLimit, tenantLimit, expiresAt: Date.now() + ttl, enqueuedAt: Date.now() }; admissions.set(holder, item); }
      item.globalLimit = Math.min(item.globalLimit, globalLimit); item.tenantLimit = Math.min(item.tenantLimit, tenantLimit); item.expiresAt = Date.now() + ttl;
      if (item.state === "active") { global.set(holder, item.expiresAt); tenantSlots.set(holder, item.expiresAt); }
      promote();
      return item.state === "active" ? Response.json({ status: "admitted", fencing_token: item.token })
        : Response.json({ status: "waiting", position: 1 });
    }
    const item = admissions.get(holder);
    if (path.endsWith("/cancel")) {
      if (item?.state === "active") return Response.json({ cancelled: false, active: true }, { status: 409 });
      admissions.delete(holder); global.delete(holder); tenantSlots.delete(holder); promote(); return Response.json({ cancelled: Boolean(item) });
    }
    if (path.endsWith("/release")) {
      const released = Boolean(item?.state === "active" && item.token === token);
      if (released) { admissions.delete(holder); global.delete(holder); tenantSlots.delete(holder); promote(); }
      return Response.json({ released });
    }
    return Response.json({ error_code: "not_found" }, { status: 404 });
  } }) }, admissions, markQueueFull: () => { fullNextRequest = true; } };
}
function runtime(options: { tier?: string; cpu?: number; memory?: number; profile?: string; capacity?: ReturnType<typeof capacityService>;
  capacityServiceUnavailable?: boolean;
  snapshots?: boolean; erased?: boolean; writerAdmissionFails?: boolean; loseMainClaimAck?: boolean; omitBudgetReservationReceipt?: boolean;
  budgetProjectId?: string; budgetReserveStatus?: 402 | 503; recoveryStore?: boolean; projectRuntime?: { id: string; capabilities: string[] }; projectRuntimeDeployed?: boolean;
  imageProfileId?: string; destroyFailures?: number } = {}) {
  const records = new Map<string, any>();
  const projectMainRegistry = new Map<string, { runtimeObjectName: string; allocationGeneration: number; allocationToken?: string;
    budgetReservationId?: string; fencingToken: number; activeBranch: string; state: string }>();
  const budgetReservations = new Map<string, { id: string; tenantId: string; spaceId: string; projectId?: string; status: string; expiresAt: string }>();
  const capacity = options.capacity ?? capacityService();
  const billing: any[] = [];
  const snapshotRetentionWrites: string[] = [];
  const recoveryObjects = new Map<string, string>();
  const workspaceWrites: Array<{ image?: string; files: Record<string, string> }> = [];
  let runtimeWorkspaceFiles = new Map<string, string>();
  let snapshotRetentionFails = false;
  let running = false;
  let info: any;
  let alarmAt = 0;
  let task: Promise<Response> | undefined;
  let markTaskStarted: (() => void) | undefined;
  let releaseTask: ((response: Response) => void) | undefined;
  let taskStarted = new Promise<void>(resolve => { markTaskStarted = resolve; });
  let transactionTail = Promise.resolve();
  let controlReady = true;
  let workspaceErased = options.erased ?? false;
  let loseMainClaimAck = options.loseMainClaimAck ?? false;
  let configuredProfile = options.profile;
  let configuredImageProfileId = options.imageProfileId;
  let destroyFailuresRemaining = options.destroyFailures ?? 0;
  let startFailsAfterAllocation = false;
  const transport = {
    images: { base: image, tool: image,
      ...(options.projectRuntime && options.projectRuntimeDeployed !== false ? { projectProfile: projectProfileImage } : {}) }, get running() { return running; },
    start: vi.fn((args: any) => { running = true; runtimeWorkspaceFiles = new Map(); info = { image: args.containerSnapshot ? "" : args.image, labels: args.labels };
      if (startFailsAfterAllocation) { startFailsAfterAllocation = false; throw new Error("simulated_unknown_start_outcome"); } }),
    destroy: vi.fn(async () => { if (destroyFailuresRemaining > 0) { destroyFailuresRemaining -= 1; throw new Error("simulated_unknown_stop_outcome"); } running = false; }),
    inspect: vi.fn(async () => running ? info : null),
    snapshotContainer: vi.fn(async () => ({ id: "snapshot-one", size: 1024 })),
    getTcpPort: () => ({ fetch: async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (["/build", "/exec"].includes(path) && task) { markTaskStarted?.(); return task; }
      if (path === "/exec") return Response.json({ ok: true, result: { stdout: "acceptance", stderr: "", exit_code: 0 } });
      if (path === "/control/init" && !controlReady) return Response.json({ ok: false }, { status: 503 });
      if (path === "/workspace/write") {
        const body = await request.clone().json() as { files?: Record<string, string>; files_base64?: Record<string, string> };
        const files = body.files ?? Object.fromEntries(Object.entries(body.files_base64 ?? {}).map(([name, encoded]) => [name,
          new TextDecoder().decode(Uint8Array.from(atob(encoded), character => character.charCodeAt(0)))]));
        for (const [name, value] of Object.entries(files)) runtimeWorkspaceFiles.set(name, value);
        workspaceWrites.push({ image: info?.image, files: structuredClone(files) });
        return Response.json({ ok: true });
      }
      if (path === "/workspace/list") return Response.json({ files: [...runtimeWorkspaceFiles.keys()] });
      if (path === "/workspace/read") {
        const body = await request.clone().json() as { paths?: string[] };
        const files_base64 = Object.fromEntries((body.paths ?? []).flatMap(name => {
          const value = runtimeWorkspaceFiles.get(name);
          return value === undefined ? [] : [[name, btoa(value)]];
        }));
        return Response.json({ files_base64 });
      }
      return Response.json({ ok: true });
    } }),
  };
  const ctx = { id: { toString: () => "test-durable-object-id" }, container: transport, storage: {
    get: async (key: string) => structuredClone(records.get(key)), put: async (key: string, v: any) => { records.set(key, structuredClone(v)); },
    delete: async (key: string) => records.delete(key), setAlarm: async (at: number) => { alarmAt = at; },
    transaction: async (operation: (tx: any) => Promise<unknown>) => {
      if (options.writerAdmissionFails) throw new Error("storage_transaction_unavailable");
      const previous = transactionTail;
      let release!: () => void;
      transactionTail = new Promise<void>(resolve => { release = resolve; });
      await previous;
      try { return await operation({ get: async (key: string) => structuredClone(records.get(key)),
        put: async (key: string, value: unknown) => { records.set(key, structuredClone(value)); },
        delete: async (key: string) => records.delete(key) }); }
      finally { release(); }
    },
    list: async ({ prefix = "" }: { prefix?: string } = {}) => new Map([...records.entries()].filter(([key]) => key.startsWith(prefix))),
  } };
  const env = { PLATFORM_SECRET: "secret", DYNAMIC_CONTAINER_SNAPSHOTS_ENABLED: options.snapshots ? "true" : "false",
    CONCURRENCY_DO: options.capacityServiceUnavailable ? undefined : capacity.namespace,
    PLATFORM_DB: { prepare: (sql: string) => ({ bind: (...values: unknown[]) => ({
      first: async () => sql.includes("workflow_budget_reservations") ? (() => {
        const [id, tenantId, spaceId, projectId] = values as [string, string, string, string];
        const reservation = budgetReservations.get(id);
        return reservation && reservation.tenantId === tenantId && reservation.spaceId === spaceId
          && reservation.projectId === projectId
          && reservation.status === "held" && Date.parse(reservation.expiresAt) > Date.now() ? { id } : null;
      })() : sql.includes("SELECT plan_tier") ? { plan_tier: options.tier ?? "free" }
        : sql.includes("SELECT profile,image_profile_id FROM project_main_runtime_profiles")
        ? configuredProfile || configuredImageProfileId ? { profile: configuredProfile ?? "standard-1", image_profile_id: configuredImageProfileId ?? "base" } : null
        : sql.includes("SELECT profile FROM project_main_runtime_profiles") ? options.profile ? { profile: options.profile } : null
        : sql.includes("workspace_erasure_tombstones")
        ? workspaceErased ? { erased: 1 } : null : sql.includes("config_json")
        ? { config_json: JSON.stringify({ compliance: { airGappedOnly: true } }) } : { id: "space" },
      run: async () => {
        if (sql.includes("workspace_runtime_snapshot_retention")) {
          snapshotRetentionWrites.push(sql);
          if (snapshotRetentionFails) throw new Error("simulated_snapshot_retention_failure");
          return { meta: { changes: 1 } };
        }
        if (sql.includes("INSERT INTO project_main_runtime_registry")) {
          const [tenantId, spaceId, projectId, runtimeObjectName, generation, branch] = values as [string, string, string, string, number, string];
          const key = [tenantId, spaceId, projectId].join(":");
          const prior = projectMainRegistry.get(key);
          if (prior && (prior.runtimeObjectName !== runtimeObjectName || prior.allocationGeneration !== generation || prior.state === "erased")) return { meta: { changes: 0 } };
          projectMainRegistry.set(key, { runtimeObjectName, allocationGeneration: generation, allocationToken: prior?.allocationToken,
            budgetReservationId: prior?.budgetReservationId,
            fencingToken: (prior?.fencingToken ?? 0) + (prior && prior.activeBranch !== branch ? 1 : 0), activeBranch: branch, state: prior?.state ?? "registered" });
          return { meta: { changes: 1 } };
        }
        if (sql.includes("UPDATE project_main_runtime_registry")) {
          const row = [...projectMainRegistry.values()][0];
          if (!row) return { meta: { changes: 0 } };
          if (sql.includes("mark-project-main-replacement-recovery-required")) {
            const [, tenantId, spaceId, projectId, objectName, generation, branch] = values as [string, string, string, string, string, number, string];
            const matches = [tenantId, spaceId, projectId].join(":") === "tenant:space:project"
              && row.runtimeObjectName === objectName && row.allocationGeneration === generation
              && row.activeBranch === branch && row.state !== "erased";
            if (matches) row.state = "recovery_required";
            return { meta: { changes: matches ? 1 : 0 } };
          }
          if (sql.includes("recover-project-main-generation")) {
            const [, , , , objectName, generation, token, branch] = values as [string, string, string, string, number, string, string, string];
            const matches = row.runtimeObjectName === objectName && row.allocationGeneration === generation
              && row.allocationToken === token && row.activeBranch === branch;
            return { meta: { changes: matches ? 1 : 0 } };
          }
          if (sql.includes("retry-project-main-generation")) {
            const [, reservationId, , , , objectName, generation, token, branch] = values as [string, string, string, string, string, string, number, string, string];
            const matches = row.runtimeObjectName === objectName && row.allocationGeneration === generation
              && row.allocationToken === token && row.activeBranch === branch && row.state !== "erased";
            if (matches) { row.state = "recovery_required"; row.budgetReservationId = reservationId; }
            return { meta: { changes: matches ? 1 : 0 } };
          }
          if (sql.includes("claim-project-main-generation")) {
            const [generation, token, , reservationId, , , , objectName, expectedGeneration, branch] = values as [number, string, string, string, string, string, string, string, number, string];
            const matches = row.runtimeObjectName === objectName && row.allocationGeneration === expectedGeneration
              && row.activeBranch === branch && row.state !== "erased";
            if (!matches) return { meta: { changes: 0 } };
            row.allocationGeneration = generation; row.allocationToken = token; row.budgetReservationId = reservationId; row.state = "recovery_required";
            if (loseMainClaimAck) { loseMainClaimAck = false; throw new Error("simulated_lost_d1_ack"); }
            return { meta: { changes: 1 } };
          }
          if (sql.includes("activate-project-main-generation")) {
            const [, , , , objectName, generation, branch] = values as [string, string, string, string, string, number, string];
            const matches = row.runtimeObjectName === objectName && row.allocationGeneration === generation
              && row.activeBranch === branch && row.state !== "erased";
            if (matches) row.state = "active";
            return { meta: { changes: matches ? 1 : 0 } };
          }
          return { meta: { changes: 0 } };
        }
        return { meta: { changes: 1 } };
      },
    }) }) },
    CONTAINER_IMAGE_REGISTRY: JSON.stringify([
      { image, binding: "DYNAMIC_SANDBOX", schedulingPolicy: "durable_object", networkPolicy: "none",
        cpuCores: options.cpu ?? .0625, memoryMb: options.memory ?? 256 },
      ...(options.projectRuntime ? [{ image: projectProfileImage, binding: "DYNAMIC_SANDBOX", schedulingPolicy: "durable_object", networkPolicy: "none",
        cpuCores: .25, memoryMb: 1024, projectRuntime: options.projectRuntime }] : []),
    ]),
      ...(options.recoveryStore ? { SCRIPTS_R2: { put: async (key: string, value: string) => { recoveryObjects.set(key, value); },
        delete: async (key: string) => { recoveryObjects.delete(key); } } } : {}),
      BILLING_WORKER: { fetch: async (request: Request) => {
        const path = new URL(request.url).pathname;
        const body = await request.json() as any;
        billing.push({ path, ...body });
        if (path.endsWith("/reserve") && options.budgetReserveStatus !== undefined) {
          return Response.json({ error_code: "test_budget_denied" }, { status: options.budgetReserveStatus });
        }
        if (path.endsWith("/reserve") && budgetReservations.get(body.reservation_id)?.status === "settled")
          return Response.json({ error_code: "reservation_already_settled" }, { status: 409 });
        if (path.endsWith("/reserve") && !options.omitBudgetReservationReceipt) budgetReservations.set(body.reservation_id, { id: body.reservation_id,
          tenantId: request.headers.get("x-naelao-tenant-id") ?? "", spaceId: body.space_id,
          projectId: options.budgetProjectId ?? body.project_id, status: "held", expiresAt: body.expires_at });
        if (path.endsWith("/settle") || path.endsWith("/release")) {
          const reservation = budgetReservations.get(body.reservation_id);
          if (reservation) reservation.status = path.endsWith("/settle") ? "settled" : "released";
        }
        return Response.json({ ok: true, reservation_id: body.reservation_id });
      } },
  };
  let sandbox = new DynamicSandboxDO(ctx as never, env as never);
  async function invoke(path = "/prewarm", scopeChanges: Record<string, unknown> = {}) {
    const { mainComputer = false, ...overrides } = scopeChanges;
    const scope = { tenantId: "tenant", spaceId: "space", projectId: "project", actorId: "owner", agentId: "worker", runId: "run",
      ...(!mainComputer ? { installationId: "install", installationScope: "PROJECT_SHARED", image, dynamicImage: true } : {}),
      executionId: crypto.randomUUID(), timeoutMs: 55000, deadline: Date.now() + 55000, ...overrides };
    const runtimeObjectName = scope.installationId
      ? sidecarKey(scope as never) + workspaceBranchScope(scope.workspaceBranch)
      : sandboxInstanceName(scope.spaceId, scope.projectId, scope.workspaceBranch);
    const body = path === "/exec" ? { spaceId: scope.spaceId, projectId: scope.projectId, workspaceBranch: scope.workspaceBranch }
      : path === "/shell" ? { command: "printf acceptance" }
      : path === "/media/extract-audio" ? { tenantId: scope.tenantId, spaceId: scope.spaceId, projectId: scope.projectId,
        taskId: scope.runId, videoBase64: "AQID" }
      : path === "/pdf/render" ? { spaceId: scope.spaceId, projectId: scope.projectId, firstPage: 1, lastPage: 1, pdfBase64: "AQID" }
      : {};
    return sandbox.fetch(new Request("http://sandbox" + path, { method: "POST",
      body: JSON.stringify(body),
      headers: {
        "x-naelao-container-scope": JSON.stringify(scope), "x-naelao-internal-token": await mintInternalToken("secret", scope.tenantId),
        "x-naelao-runtime-object-name": runtimeObjectName,
      } }));
  }
  async function profile(reset?: boolean, suppliedToken?: string) {
    const token = suppliedToken ?? await mintInternalToken("secret", "tenant");
    return sandbox.fetch(new Request("http://sandbox/_internal/profile", { method: "POST", body: JSON.stringify({ tenantId: "tenant", ...(reset ? { reset: true } : {}) }),
      headers: { "x-naelao-internal-token": token } }));
  }
  async function privateState(body: Record<string, unknown>, suppliedToken?: string) {
    const token = suppliedToken ?? await mintInternalToken("secret", "tenant");
    return sandbox.fetch(new Request("http://sandbox/_internal/private-state", { method: "POST", body: JSON.stringify(body),
      headers: { "content-type": "application/json", "x-naelao-internal-token": token } }));
  }
  async function eraseProject() {
    const scope = { tenantId: "tenant", spaceId: "space", projectId: "project", jurisdiction: "global" };
    return sandbox.fetch(new Request("http://sandbox/_internal/workspace/erase", { method: "POST", body: JSON.stringify({ scope, confirm: true }),
      headers: { "content-type": "application/json", "x-naelao-internal-token": await mintInternalToken("secret", "tenant") } }));
  }
  return { invoke, fetch: (request: Request) => sandbox.fetch(request), profile, privateState, transport, records, capacity, env, billing, projectMainRegistry, budgetReservations, snapshotRetentionWrites, recoveryObjects, workspaceWrites, get alarmAt() { return alarmAt; }, alarm: () => sandbox.alarm(),
    setSnapshotRetentionFails: (value: boolean) => { snapshotRetentionFails = value; },
    failNextStartAfterAllocation: () => { startFailsAfterAllocation = true; },
    setImageProfile: (imageProfileId: string, profile = "standard-1") => { configuredImageProfileId = imageProfileId; configuredProfile = profile; },
    restart: () => { sandbox = new DynamicSandboxDO(ctx as never, env as never); },
    setInfo: (v: any) => { info = v; }, hangBuild: () => { taskStarted = new Promise<void>(resolve => { markTaskStarted = resolve; }); task = new Promise<Response>(resolve => { releaseTask = resolve; }); },
    waitForExecution: () => taskStarted,
    releaseExecution: () => { releaseTask?.(Response.json({ ok: true })); task = undefined; },
    setControlReady: (value: boolean) => { controlReady = value; }, setWorkspaceErased: (value: boolean) => { workspaceErased = value; }, eraseProject
    };
}
afterEach(() => vi.restoreAllMocks());

describe("Cloudflare dynamic execution", () => {
  it("denies a Project operation missing from the current image before recording or reserving work", async () => {
    const r = runtime();
    const response = await r.invoke("/build", { mainComputer: true, requiredCapabilities: ["extension.native_execute"] });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ ok: false, error_code: "project_runtime_capability_unavailable",
      missing_capabilities: ["extension.native_execute"], eligible_profiles: [] });
    expect(r.capacity.calls).toHaveLength(0);
    expect(r.billing.filter(v => v.path.endsWith("/reserve"))).toHaveLength(0);
    expect(r.transport.start).not.toHaveBeenCalled();
    expect([...r.records.keys()].some(key => key.startsWith("execution:"))).toBe(false);
  });

  it("reports only deployed approved image profiles that satisfy every requested Project capability", async () => {
    const r = runtime({ projectRuntime: { id: "native-tools", capabilities: ["extension.native_execute", "media.audio_extract"] } });
    const response = await r.invoke("/exec", { mainComputer: true, requiredCapabilities: ["extension.native_execute", "media.audio_extract"] });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error_code: "project_runtime_capability_unavailable",
      missing_capabilities: ["extension.native_execute"], eligible_profiles: ["native-tools"] });
    expect(r.capacity.calls).toHaveLength(0);
    expect(r.billing.filter(v => v.path.endsWith("/reserve"))).toHaveLength(0);
    expect(r.transport.start).not.toHaveBeenCalled();
  });

  it("does not advertise a Project profile absent from the deployed image map", async () => {
    const r = runtime({ projectRuntime: { id: "native-tools", capabilities: ["extension.native_execute", "media.audio_extract"] }, projectRuntimeDeployed: false });
    const response = await r.invoke("/exec", { mainComputer: true, requiredCapabilities: ["extension.native_execute"] });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error_code: "project_runtime_capability_unavailable", eligible_profiles: [] });
    expect(r.capacity.calls).toHaveLength(0);
    expect(r.billing.filter(v => v.path.endsWith("/reserve"))).toHaveLength(0);
    expect(r.transport.start).not.toHaveBeenCalled();
  });

  it("rejects an installed extension image that is not the exact owner-selected Project image before admission", async () => {
    const r = runtime({ projectRuntime: { id: "native-tools", capabilities: ["extension.native_execute"] }, imageProfileId: "native-tools" });
    const response = await r.invoke("/exec", { mainComputer: true, requiredCapabilities: ["extension.native_execute"], requiredImage: image });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ ok: false, error_code: "project_runtime_extension_image_unselected" });
    expect(r.capacity.calls).toHaveLength(0);
    expect(r.billing.filter(v => v.path.endsWith("/reserve"))).toHaveLength(0);
    expect(r.transport.start).not.toHaveBeenCalled();
    expect([...r.records.keys()].some(key => key.startsWith("execution:"))).toBe(false);
  });

  it("fails closed on private-state requests while the independent backup feature is unconfigured", async () => {
    const r = runtime();
    const response = await r.privateState({ tenantId: "tenant", action: "capture",
      scope: { tenantId: "tenant", spaceId: "space", projectId: "project", jurisdiction: "global" },
      requestId: "capture-1", expectedManifestVersion: 1 });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error_code: "project_main_private_state_backup_disabled" });
    expect(r.transport.start).not.toHaveBeenCalled();
    const unauthorized = await r.privateState({ tenantId: "tenant" }, await mintInternalToken("secret", "other-tenant"));
    expect(unauthorized.status).toBe(403);
  });

  it("keeps one project main runtime across branch handoffs and advances its fence", async () => {
    const r = runtime();
    const key = "tenant:space:project";
    expect((await r.invoke("/prewarm", { mainComputer: true })).status).toBe(200);
    expect(r.projectMainRegistry.get(key)).toMatchObject({
      runtimeObjectName: "sandbox:space:project", allocationGeneration: 1, fencingToken: 0, activeBranch: "main", state: "active",
    });
    expect(r.projectMainRegistry.get(key)?.budgetReservationId).toMatch(/^container:/);
    expect(r.budgetReservations.get(r.projectMainRegistry.get(key)!.budgetReservationId!)?.status).toBe("held");
    const handoff = await r.invoke("/prewarm", { mainComputer: true, workspaceBranch: "feature/research" });
    expect(handoff.status, await handoff.clone().text()).toBe(200);
    expect(r.projectMainRegistry.get(key)).toMatchObject({ fencingToken: 1, activeBranch: "feature/research" });
    expect((await r.invoke("/prewarm", { mainComputer: true, workspaceBranch: "feature/research" })).status).toBe(200);
    expect(r.projectMainRegistry.get(key)).toMatchObject({ fencingToken: 1, activeBranch: "feature/research" });
    const race = await r.invoke("/prewarm", { mainComputer: true, workspaceBranch: "race/task/model-a" });
    expect(race.status, await race.clone().text()).toBe(200);
    expect(r.projectMainRegistry.get(key)).toMatchObject({
      runtimeObjectName: "sandbox:space:project", allocationGeneration: 1, fencingToken: 2,
      activeBranch: "race/task/model-a", state: "active",
    });
    expect(r.projectMainRegistry.size).toBe(1);
    expect(r.transport.start).toHaveBeenCalledOnce();
    expect(r.capacity.calls.filter(v => v === "/compute-admission/request")).toHaveLength(1);
    expect(r.billing.filter(v => v.path.endsWith("/reserve"))).toHaveLength(1);
  });

  it("admits concurrent Bash, FFmpeg and PDF requests from Project branches onto one allocation", async () => {
    const r = runtime({ tier: "growth", profile: "standard-1", imageProfileId: "media-documents",
      projectRuntime: { id: "media-documents", capabilities: ["media.audio_extract", "media.frame_extract", "document.pdf_render"] } });
    const calls = [
      { path: "/shell", scope: { mainComputer: true, workspaceBranch: "main", executionId: "parallel-project-bash", runId: "bash-task" } },
      { path: "/media/extract-audio", scope: { mainComputer: true, actorId: "attachment-reader", workspaceBranch: "race/task/ffmpeg",
        executionId: "parallel-project-ffmpeg", runId: "ffmpeg-task", requiredCapabilities: ["media.audio_extract"] } },
      { path: "/pdf/render", scope: { mainComputer: true, actorId: "attachment-reader", workspaceBranch: "workers/pdf",
        executionId: "parallel-project-pdf", runId: "pdf-task", requiredCapabilities: ["document.pdf_render"] } },
    ] as const;
    const responses = await Promise.all(calls.map(({ path, scope }) => r.invoke(path, scope)));

    expect(responses.map(response => response.status), await Promise.all(responses.map(response => response.clone().text()))).toEqual([200, 200, 200]);
    expect(r.projectMainRegistry.size).toBe(1);
    expect(r.projectMainRegistry.get("tenant:space:project")).toMatchObject({
      runtimeObjectName: "sandbox:space:project", allocationGeneration: 1, state: "active",
    });
    expect(r.transport.start).toHaveBeenCalledOnce();
    expect(r.capacity.calls.filter(path => path === "/compute-admission/request")).toHaveLength(1);
    expect(r.billing.filter(entry => entry.path.endsWith("/reserve"))).toHaveLength(1);
  });

  it("starts separate Project main allocations under distinct runtime identities", async () => {
    const capacity = capacityService();
    const projectA = runtime({ tier: "growth", capacity });
    const projectB = runtime({ tier: "growth", capacity });
    const [responseA, responseB] = await Promise.all([
      projectA.invoke("/prewarm", { mainComputer: true, projectId: "project-a", executionId: "project-a-start" }),
      projectB.invoke("/prewarm", { mainComputer: true, projectId: "project-b", executionId: "project-b-start" }),
    ]);

    expect(responseA.status).toBe(200);
    expect(responseB.status).toBe(200);
    expect(projectA.projectMainRegistry.get("tenant:space:project-a")).toMatchObject({ runtimeObjectName: "sandbox:space:project-a", allocationGeneration: 1, state: "active" });
    expect(projectB.projectMainRegistry.get("tenant:space:project-b")).toMatchObject({ runtimeObjectName: "sandbox:space:project-b", allocationGeneration: 1, state: "active" });
    expect(projectA.transport.start).toHaveBeenCalledOnce();
    expect(projectB.transport.start).toHaveBeenCalledOnce();
    expect(capacity.held.get("tenant:tenant")?.size).toBe(2);
  });

  it("registers a cold race-branch start as the Project main allocation", async () => {
    const r = runtime();
    const response = await r.invoke("/prewarm", { mainComputer: true, workspaceBranch: "race/task/model-a" });
    expect(response.status, await response.clone().text()).toBe(200);
    expect(r.projectMainRegistry.get("tenant:space:project")).toMatchObject({
      runtimeObjectName: "sandbox:space:project", allocationGeneration: 1, fencingToken: 0,
      activeBranch: "race/task/model-a", state: "active",
    });
    expect(r.records.get("workspace_runtime_generation")).toBe(1);
    expect(r.transport.start).toHaveBeenCalledOnce();
  });

  it("applies a persisted project main size preference at allocation time", async () => {
    const r = runtime({ profile: "lite" });
    const response = await r.invoke("/prewarm", { mainComputer: true });
    expect(response.status, await response.clone().text()).toBe(200);
    expect(r.transport.start).toHaveBeenCalledWith(expect.objectContaining({ instance: "lite" }));
  });

  it("starts the exact owner-selected deployed Project image profile at its minimum size", async () => {
    const r = runtime({ profile: "standard-1", imageProfileId: "media-documents",
      projectRuntime: { id: "media-documents", capabilities: ["media.audio_extract", "media.frame_extract", "document.pdf_render"] } });
    const response = await r.invoke("/prewarm", { mainComputer: true, requiredCapabilities: ["media.audio_extract"] });
    expect(response.status, await response.clone().text()).toBe(200);
    expect(r.transport.start).toHaveBeenCalledWith(expect.objectContaining({ image: projectProfileImage, instance: "standard-1" }));
    expect(r.records.get("dynamic_selection")).toMatchObject({ image: projectProfileImage, imageProfileId: "media-documents", profile: "standard-1" });
  });

  it("rejects a saved Project image profile when its selected size is below the image minimum", async () => {
    const r = runtime({ profile: "lite", imageProfileId: "media-documents",
      projectRuntime: { id: "media-documents", capabilities: ["media.audio_extract"] } });
    const response = await r.invoke("/exec", { mainComputer: true });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error_code: "project_runtime_profile_below_image_minimum" });
    expect(r.transport.start).not.toHaveBeenCalled();
    expect(r.capacity.calls).toHaveLength(0);
    expect(r.billing.filter(v => v.path.endsWith("/reserve"))).toHaveLength(0);
    expect([...r.records.keys()].some(key => key.startsWith("execution:"))).toBe(false);
  });

  it("fails closed before resource admission when a saved Project image digest leaves the deployed map", async () => {
    const r = runtime({ profile: "standard-1", imageProfileId: "media-documents", projectRuntimeDeployed: false,
      projectRuntime: { id: "media-documents", capabilities: ["media.audio_extract"] } });
    const response = await r.invoke("/prewarm", { mainComputer: true });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error_code: "project_runtime_image_profile_unavailable" });
    expect(r.transport.start).not.toHaveBeenCalled();
    expect(r.capacity.calls).toHaveLength(0);
    expect(r.billing.filter(v => v.path.endsWith("/reserve"))).toHaveLength(0);
    expect([...r.records.keys()].some(key => key.startsWith("execution:"))).toBe(false);
  });

  it("does not start a different eligible Project image when the saved profile lacks a requested capability", async () => {
    const r = runtime({ profile: "standard-1", imageProfileId: "media-documents",
      projectRuntime: { id: "media-documents", capabilities: ["extension.native_execute"] } });
    const response = await r.invoke("/exec", { mainComputer: true, requiredCapabilities: ["media.audio_extract"] });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error_code: "project_runtime_capability_unavailable",
      missing_capabilities: ["media.audio_extract"], eligible_profiles: ["base"] });
    expect(r.transport.start).not.toHaveBeenCalled();
    expect(r.capacity.calls).toHaveLength(0);
    expect(r.billing.filter(v => v.path.endsWith("/reserve"))).toHaveLength(0);
  });

  it("keeps a pending replacement fenced after unknown stop outcomes and resumes only after stop confirmation", async () => {
    const r = runtime({ projectRuntime: { id: "media-documents", capabilities: ["media.audio_extract"] }, destroyFailures: 2 });
    expect((await r.invoke("/prewarm", { mainComputer: true })).status).toBe(200);
    r.setImageProfile("media-documents");

    const blocked = await r.invoke("/prewarm", { mainComputer: true, executionId: "replacement-stop-unknown" });
    expect(blocked.status).toBe(409);
    expect(r.transport.start).toHaveBeenCalledOnce();
    expect(r.records.get("project_main_replacement")).toMatchObject({ phase: "stopping", toImage: projectProfileImage });
    expect(r.projectMainRegistry.get("tenant:space:project")).toMatchObject({ allocationGeneration: 1, state: "recovery_required" });

    const resumed = await r.invoke("/prewarm", { mainComputer: true, executionId: "replacement-stop-reconciled" });
    expect(resumed.status, await resumed.clone().text()).toBe(200);
    expect(r.transport.start).toHaveBeenCalledTimes(2);
    expect(r.transport.start).toHaveBeenLastCalledWith(expect.objectContaining({ image: projectProfileImage }));
    expect(r.projectMainRegistry.get("tenant:space:project")).toMatchObject({ allocationGeneration: 2, state: "active" });
    expect(r.records.has("project_main_replacement")).toBe(false);
    const settlementIndex = r.billing.findIndex(v => v.path.endsWith("/settle"));
    const replacementReservationIndex = r.billing.findIndex((v, index) => index > settlementIndex && v.path.endsWith("/reserve"));
    expect(settlementIndex).toBeGreaterThanOrEqual(0);
    expect(replacementReservationIndex).toBeGreaterThan(settlementIndex);
  });

  it("abandons an uncertain started generation only after confirmed stop, then starts the next generation", async () => {
    const r = runtime({ projectRuntime: { id: "media-documents", capabilities: ["media.audio_extract"] } });
    expect((await r.invoke("/prewarm", { mainComputer: true })).status).toBe(200);
    r.setImageProfile("media-documents");
    r.failNextStartAfterAllocation();

    const uncertain = await r.invoke("/prewarm", { mainComputer: true, executionId: "replacement-start-unknown" });
    expect(uncertain.status).toBe(409);
    expect(r.transport.start).toHaveBeenCalledTimes(2);
    expect(r.transport.running).toBe(false);
    expect(r.records.get("project_main_replacement")).toMatchObject({ phase: "stopped", toImage: projectProfileImage });
    expect(r.projectMainRegistry.get("tenant:space:project")).toMatchObject({ allocationGeneration: 2, state: "recovery_required" });

    const retry = await r.invoke("/prewarm", { mainComputer: true, executionId: "replacement-start-retry" });
    expect(retry.status, await retry.clone().text()).toBe(200);
    expect(r.transport.start).toHaveBeenCalledTimes(3);
    expect(r.projectMainRegistry.get("tenant:space:project")).toMatchObject({ allocationGeneration: 3, state: "active" });
    expect(r.records.has("project_main_replacement")).toBe(false);
  });

  it("hydrates the replacement from the checked Project workspace after dropping an old-image snapshot", async () => {
    let now = 3_100_000; vi.spyOn(Date, "now").mockImplementation(() => now);
    const r = runtime({ snapshots: true,
      projectRuntime: { id: "media-documents", capabilities: ["media.audio_extract"] } });
    const workspaceScope = { tenantId: "tenant", spaceId: "space", projectId: "project", jurisdiction: "global" as const };
    const content = new TextEncoder().encode("canonical-project-workspace");
    const contentHash = await sha256(new TextDecoder().decode(content));
    const objectKey = `workspace-v1/tenant/space/project/global/content/${contentHash}`;
    const entry = { path: "README.md", sha256: contentHash, size: content.byteLength, executable: false, objectKey };
    const branchHeads = new Set(["main"]);
    const headFor = (branch: string) => ({ version: 1 as const, scope: workspaceScope, branch, revision: 1,
      manifestHash: "f".repeat(64), parentRevision: null, publicationId: null, updatedAt: new Date(now).toISOString() });
    const coordinator = { idFromName: (value: string) => value, get: () => ({ fetch: async (request: Request) => {
      const url = new URL(request.url);
      if (url.pathname === "/v1/head") return Response.json({ head: headFor(url.searchParams.get("branch") ?? "main") });
      if (url.pathname === "/v1/read") return Response.json({ entries: [entry], head: headFor(url.searchParams.get("branch") ?? "main") });
      if (url.pathname === "/v1/branch") {
        const body = await request.json() as { branch: string };
        branchHeads.add(body.branch);
        return Response.json({ created: true });
      }
      if (url.pathname === "/v1/open") {
        const body = await request.json() as { branch: string; allocationGeneration: number };
        return Response.json({ session: { id: `session-${body.allocationGeneration}`, fence: body.allocationGeneration,
          allocationGeneration: body.allocationGeneration, branch: body.branch } });
      }
      if (url.pathname === "/v1/close") return Response.json({ closed: true });
      return Response.json({ error_code: "not_found" }, { status: 404 });
    } }) };
    const workspaceBucket = {
      head: async (key: string) => key === objectKey ? { size: content.byteLength, etag: "content-etag", customMetadata: { sha256: contentHash } } : null,
      get: async (key: string) => key === objectKey ? { size: content.byteLength, arrayBuffer: async () => new Uint8Array(content).buffer } : null,
      list: async () => ({ objects: [], truncated: false }),
      put: async () => ({ etag: "unused" }),
    };
    Object.assign(r.env as unknown as Record<string, unknown>, { UNIFIED_WORKSPACE_ENABLED: "true",
      WORKSPACE_COORDINATOR: coordinator, SCRIPTS_R2: workspaceBucket });

    const initial = await r.invoke("/exec", { mainComputer: true, executionId: "checked-workspace-before" });
    expect(initial.status, await initial.clone().text()).toBe(200);
    expect(r.workspaceWrites.at(-1)).toMatchObject({ image, files: { "README.md": "canonical-project-workspace" } });
    now += 60_001;
    await r.alarm();
    expect(r.records.get("dynamic_snapshot")?.imageDigest).toBe(await sha256(image));

    r.setImageProfile("media-documents");
    const replaced = await r.invoke("/exec", { mainComputer: true, executionId: "checked-workspace-after" });
    expect(replaced.status, await replaced.clone().text()).toBe(200);
    expect(r.transport.start).toHaveBeenLastCalledWith(expect.objectContaining({ image: projectProfileImage }));
    expect(r.transport.start.mock.calls.at(-1)?.[0].containerSnapshot).toBeUndefined();
    expect(r.records.has("dynamic_snapshot")).toBe(false);
    expect(r.snapshotRetentionWrites.some(sql => sql.includes("SET\n    state=CASE"))).toBe(true);
    expect(r.workspaceWrites.at(-1)).toMatchObject({ image: projectProfileImage, files: { "README.md": "canonical-project-workspace" } });
    expect(branchHeads.has("main")).toBe(true);
  });

  it("prewarms then executes the real Tier 6 runner path without colliding with the command receipt", async () => {
    const r = runtime();
    const scope = { tenantId: "tenant", spaceId: "space", projectId: "project", jurisdiction: "global" };
    const head = { version: 1, scope, branch: "main", revision: 1, manifestHash: "f".repeat(64),
      parentRevision: null, publicationId: null, updatedAt: new Date().toISOString() };
    Object.assign(r.env, { UNIFIED_WORKSPACE_ENABLED: "true",
      WORKSPACE_COORDINATOR: { idFromName: (name: string) => name, get: () => ({ fetch: async (request: Request) => {
        const url = new URL(request.url);
        const branch = url.searchParams.get("branch") ?? "main";
        switch (url.pathname) {
          case "/v1/head": return Response.json({ head: { ...head, branch } });
          case "/v1/read": return Response.json({ head: { ...head, branch }, entries: [] });
          case "/v1/open": return Response.json({ session: { id: "qa-fenced-session", fence: 1, allocationGeneration: 1,
            branch: (await request.json<{ branch: string }>()).branch } });
          case "/v1/close": return Response.json({ closed: true });
          case "/v1/branch": return Response.json({ created: true });
          default: return new Response(null, { status: 404 });
        }
      } }) },
      SCRIPTS_R2: { get: async () => null, head: async () => null, list: async () => ({ objects: [], truncated: false }) },
    });
    const runner = buildCodeRunner({
      toolSandbox: { idFromName: (name: string) => name, get: () => ({ fetch: r.fetch }) } as never,
      platformSecret: "secret",
      authorizeContainer: async () => true,
    });
    const onContainerPrewarm = vi.fn();
    const result = await runner.run({ name: "code-exec.execute_bash", code: BASH_HARNESS, tier: 6,
      onContainerPrewarm,
      args: { commands: "bash -c 'printf %s acceptance'", timeout: 10 },
      tenantId: "tenant", spaceId: "space", projectId: "project",
      agentId: "worker", userId: "owner", maxTier: 6, runId: "qa-smoke-run", executionId: "qa-smoke-exec",
    });
    expect(onContainerPrewarm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ok: true, output: expect.objectContaining({ status: "warm", mutation_executed: false }),
    }));
    expect(result.error, "sandbox should not reject the request").toBeUndefined();
    expect(result).toMatchObject({ ok: true, actual_tier: 6, engine: "container", output: { stdout: "acceptance", exit_code: 0 } });
    expect(r.records.get("execution:qa-smoke-exec")).toMatchObject({ status: "committed" });
    expect(r.transport.start).toHaveBeenCalledTimes(1);
    expect(r.billing.filter((entry) => entry.path.endsWith("/reserve"))).toHaveLength(1);
  });

  it("inspects only the original QA receipt and never starts or destroys a provider", async () => {
    const r = runtime();
    const scope = { tenantId: "tenant", spaceId: STAGING_CONTAINER_SPACE, projectId: STAGING_CONTAINER_PROJECT };
    const runId = "staging-container-smoke-v1";
    const query = (token: string, fresh = false) => r.fetch(new Request("http://sandbox/_internal/qa/cloudflare-smoke-inspect", {
      method: "POST", headers: { "x-naelao-internal-token": token }, body: JSON.stringify({ ...scope, fresh }),
    }));
    const token = await mintInternalToken("secret", scope.tenantId);
    Object.assign(r.env, { ENVIRONMENT: "production", QA_SEED_ENABLED: "true" });
    expect((await query(token)).status).toBe(404);
    Object.assign(r.env, { ENVIRONMENT: "staging" });
    expect((await query("invalid")).status).toBe(404);
    expect(await (await query(token)).json()).toEqual({ original_execution: "unknown", provider: "unknown" });
    r.records.set("execution:" + runId, { scope: { ...scope, runId }, status: "committed",
      response: { status: 200, body: JSON.stringify({ ok: true, result: { status: "warm", mutation_executed: false } }) } });
    expect(await (await query(token)).json()).toEqual({ original_execution: "prewarm_committed", provider: "stopped", meter_held: false });
    r.transport.inspect.mockRejectedValueOnce(new Error("provider unavailable"));
    expect(await (await query(token)).json()).toEqual({ original_execution: "prewarm_committed", provider: "unknown", meter_held: false });
    expect(await (await query(token, true)).json()).toEqual({ original_execution: "not_recorded", provider: "stopped", meter_held: false });
    const freshId = "staging-container-smoke-v2";
    r.records.set("execution:" + freshId, { scope: { ...scope, runId: freshId }, status: "committed" });
    expect(await (await query(token, true)).json()).toEqual({ original_execution: "committed", provider: "stopped", meter_held: false });
    expect(r.transport.start).not.toHaveBeenCalled();
    expect(r.transport.destroy).not.toHaveBeenCalled();
    expect(r.billing).toEqual([]);
  });

  it.each([402, 503] as const)(
    "does not start the managed Cloudflare container when reserving compute returns %s",
    async (budgetReserveStatus) => {
      const r = runtime({ budgetReserveStatus });
      const response = await r.invoke("/shell", {
        mainComputer: true,
        executionId: `qa-smoke-reserve-${budgetReserveStatus}`,
      });

      expect(response.ok).toBe(false);
      expect(r.transport.start).not.toHaveBeenCalled();
      expect(r.transport.running).toBe(false);
      expect(r.projectMainRegistry.get("tenant:space:project")).toMatchObject({
        allocationGeneration: 0,
        state: "registered",
      });
      expect(r.billing.filter((entry) => entry.path.endsWith("/reserve"))).toEqual([
        expect.objectContaining({
          space_id: "space",
          project_id: "project",
          credits: Math.ceil(dynamicCreditsPerHour("standard-1") / 10),
        }),
      ]);
      expect(r.billing.some((entry) => entry.path.endsWith("/settle"))).toBe(false);
      expect(r.budgetReservations.size).toBe(0);
    }
  );

  it("does not claim a project-main allocation when the authoritative budget hold is absent", async () => {
    const r = runtime({ omitBudgetReservationReceipt: true });
    const response = await r.invoke("/prewarm", { mainComputer: true });
    expect(response.ok).toBe(false);
    expect(r.transport.start).not.toHaveBeenCalled();
    expect(r.projectMainRegistry.get("tenant:space:project")).toMatchObject({ allocationGeneration: 0, state: "registered" });
  });

  it("does not accept a held budget reservation scoped to a different project", async () => {
    const r = runtime({ budgetProjectId: "another-project" });
    const response = await r.invoke("/prewarm", { mainComputer: true });
    expect(response.ok).toBe(false);
    expect(r.transport.start).not.toHaveBeenCalled();
    expect(r.projectMainRegistry.get("tenant:space:project")).toMatchObject({ allocationGeneration: 0, state: "registered" });
  });

  it("rejects a stale local generation before starting a replacement container", async () => {
    const r = runtime();
    const key = "tenant:space:project";
    expect((await r.invoke("/prewarm", { mainComputer: true })).status).toBe(200);
    await r.transport.destroy();
    r.records.set("workspace_runtime_generation", 0);
    r.projectMainRegistry.get(key)!.allocationGeneration = 4;
    r.restart();

    const response = await r.invoke("/prewarm", { mainComputer: true });
    expect(response.status).toBe(503);
    expect(r.transport.start).toHaveBeenCalledOnce();
    expect(r.projectMainRegistry.get(key)?.allocationGeneration).toBe(4);
  });

  it("starts the next main generation only after the failed start was stopped and settled", async () => {
    const r = runtime();
    r.failNextStartAfterAllocation();
    expect((await r.invoke("/prewarm", { mainComputer: true, executionId: "cold-failed" })).status).toBe(409);
    expect(r.transport.running).toBe(false);
    const failed = r.projectMainRegistry.get("tenant:space:project")!;
    expect(failed).toMatchObject({ allocationGeneration: 1, state: "recovery_required" });
    const settledId = failed.budgetReservationId!;
    expect(r.budgetReservations.get(settledId)?.status).toBe("settled");

    r.restart();
    r.transport.inspect.mockRejectedValueOnce(new Error("provider inspection unavailable"));
    const before = r.billing.length;
    const refused = await r.invoke("/prewarm", { mainComputer: true, executionId: "cold-no-proof" });
    expect(await refused.json()).toMatchObject({ ok: false, error: "Error: project_main_prior_shutdown_unverified" });
    expect(r.billing).toHaveLength(before);
    expect(r.transport.start).toHaveBeenCalledTimes(1);
    expect(r.transport.destroy).toHaveBeenCalledTimes(1);
    expect(r.records.get("project_main_generation_attempt")).toMatchObject({ generation: 1, budgetReservationId: settledId });

    const next = await r.invoke("/prewarm", { mainComputer: true, executionId: "cold-next" });
    expect(next.status, await next.clone().text()).toBe(200);
    expect(r.transport.start).toHaveBeenCalledTimes(2);
    const active = r.projectMainRegistry.get("tenant:space:project")!;
    expect(active).toMatchObject({ allocationGeneration: 2, state: "active" });
    expect(active.budgetReservationId).not.toBe(settledId);
    expect(r.budgetReservations.get(settledId)?.status).toBe("settled");
  });

  it("recovers a main allocation generation when the D1 claim acknowledgement is lost", async () => {
    const r = runtime({ loseMainClaimAck: true });
    const key = "tenant:space:project";
    const interrupted = await r.invoke("/prewarm", { mainComputer: true });
    expect(interrupted.status).toBe(409);
    expect(r.projectMainRegistry.get(key)).toMatchObject({ allocationGeneration: 1, state: "recovery_required" });
    expect(r.transport.start).not.toHaveBeenCalled();

    r.restart();
    const recovered = await r.invoke("/prewarm", { mainComputer: true });
    expect(recovered.status, await recovered.clone().text()).toBe(200);
    expect(r.projectMainRegistry.get(key)).toMatchObject({ allocationGeneration: 1, state: "active", budgetReservationId: expect.stringMatching(/^container:/) });
    expect(r.transport.start).toHaveBeenCalledOnce();
    expect(r.records.get("workspace_runtime_generation")).toBe(1);
  });

  it("serializes project-main writers across race and worker branches until the active run finishes", async () => {
    const r = runtime({ tier: "growth" });
    r.hangBuild();
    const first = r.invoke("/build", { mainComputer: true, executionId: "writer-one", workspaceBranch: "race/task/model-a" });
    const firstState = await Promise.race([
      r.waitForExecution().then(() => "harness_started"),
      first.then(async (response) => `request_returned_${response.status}_${(await response.clone().text()).slice(0,160)}`),
      new Promise<string>((resolve) => setTimeout(() => resolve("request_stalled_before_harness"), 1500)),
    ]);
    expect(firstState).toBe("harness_started");
    let competingCompleted = false;
    const competing = r.invoke("/build", { mainComputer: true, executionId: "writer-two", workspaceBranch: "workers/next" })
      .then((response) => { competingCompleted = true; return response; });
    await Promise.resolve();
    expect(competingCompleted).toBe(false);
    r.releaseExecution();
    expect((await first).status).toBe(200);
    expect((await competing).status).toBe(200);
  });

  it("fails closed before container work when project-main writer admission storage is unavailable", async () => {
    const r = runtime({ writerAdmissionFails: true });
    const response = await r.invoke("/build", { mainComputer: true, workspaceBranch: "race/task/model-a" });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "project_main_writer_admission_unavailable" });
    expect(r.transport.start).not.toHaveBeenCalled();
  });

  it("fails closed before billing or start when the compute admission binding is unavailable", async () => {
    const r = runtime({ capacityServiceUnavailable: true });
    const response = await r.invoke("/prewarm", { mainComputer: true, executionId: "admission-service-unavailable" });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ ok: false, error: "Error: container_capacity_service_unavailable" });
    expect(r.transport.start).not.toHaveBeenCalled();
    expect(r.billing.filter(entry => entry.path.endsWith("/reserve"))).toHaveLength(0);
    expect(r.capacity.calls).toHaveLength(0);
  });

  it("exposes tenant-authenticated managed profile status and reset", async () => {
    let now = 2_000_000; vi.spyOn(Date, "now").mockImplementation(() => now);
    const r = runtime({ snapshots: true });
    expect(await (await r.profile()).json()).toMatchObject({ enabled: true, state: "empty", can_restore: false });
    await r.invoke();
    expect(await (await r.profile()).json()).toMatchObject({ state: "active", can_restore: false });
    now += 5001;
    await r.alarm();
    expect(await (await r.profile()).json()).toMatchObject({ state: "checkpointed", can_restore: true });
    expect(await (await r.profile(true)).json()).toEqual({ reset: true, providerSnapshotPurge: "not_supported" });
    expect(r.records.has("dynamic_snapshot")).toBe(false);
    expect(r.records.has("dynamic_selection")).toBe(false);
    expect(r.transport.destroy).toHaveBeenCalledOnce();
  });
  it("serializes snapshot reset after an in-flight idle snapshot save", async () => {
    let now = 2_100_000; vi.spyOn(Date, "now").mockImplementation(() => now);
    const r = runtime({ snapshots: true });
    expect((await r.invoke()).status).toBe(200);
    now += 5001;
    await r.alarm();
    const lastGood = structuredClone(r.records.get("dynamic_snapshot"));
    expect(lastGood?.id).toBe("snapshot-one");
    expect((await r.invoke()).status).toBe(200);

    let announceSnapshot!: () => void;
    let releaseSnapshot!: () => void;
    const snapshotStarted = new Promise<void>(resolve => { announceSnapshot = resolve; });
    const snapshotGate = new Promise<void>(resolve => { releaseSnapshot = resolve; });
    r.transport.snapshotContainer.mockImplementationOnce(async () => {
      announceSnapshot();
      await snapshotGate;
      return { id: "snapshot-two", size: 2048 };
    });
    now += 5001;
    const saving = r.alarm();
    await snapshotStarted;
    const reset = r.profile(true);
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(r.records.get("dynamic_snapshot")).toEqual(lastGood);

    releaseSnapshot();
    await saving;
    expect(await (await reset).json()).toEqual({ reset: true, providerSnapshotPurge: "not_supported" });
    expect(r.records.has("dynamic_snapshot")).toBe(false);
    expect(r.records.has("dynamic_selection")).toBe(false);
  });
  it("rejects unauthenticated profile reads and resets", async () => {
    const r = runtime();
    expect((await r.profile(false, "invalid-token")).status).toBe(403);
    expect(r.records.size).toBe(0);
  });
  it("chooses the smallest supported size and enforces plan resource ceilings", () => {
    expect(selectDynamicProfile(.0625, 256)).toBe("lite");
    expect(selectDynamicProfile(.25, 1024)).toBe("standard-1");
    expect(selectDynamicProfile(1, 4096)).toBe("standard-2");
    expect(() => selectDynamicProfile(5, 256)).toThrow("unsupported");
    expect(() => assertDynamicPlan("standard-2", "free")).toThrow("subscription_resource_limit");
    expect(dynamicCreditsPerHour("standard-1")).toBeGreaterThan(dynamicCreditsPerHour("lite"));
  });
  it("starts the approved image as lite and reuses a warm allocation without new leases or billing reservations", async () => {
    const r = runtime();
    expect((await r.invoke()).status).toBe(200);
    expect(r.transport.start).toHaveBeenCalledWith(expect.objectContaining({ image, instance: "lite", enableInternet: false }));
    expect((await r.invoke()).status).toBe(200);
    expect(r.transport.start).toHaveBeenCalledOnce();
    expect(r.capacity.calls.filter(v => v === "/compute-admission/request")).toHaveLength(1);
    expect(r.billing.filter(v => v.path.endsWith("/reserve"))).toHaveLength(1);
    expect(r.records.get("container_meter").creditsPerHour).toBe(dynamicCreditsPerHour("lite"));
  });
  it("persists a capacity-wait receipt and dispatches only on an exact invocation retry", async () => {
    const r = runtime();
    const held = r.capacity.held.get("tenant:tenant") ?? new Map<string, number>();
    held.set("other-invocation", Date.now() + 60_000);
    r.capacity.held.set("tenant:tenant", held);
    const executionId = "capacity-wait-1";
    const deadline = Date.now() + 55_000;
    const waiting = await r.invoke("/prewarm", { executionId, deadline });
    expect(waiting.status).toBe(429);
    expect(await waiting.json()).toMatchObject({ status: "waiting_for_capacity", admission_id: executionId,
      retry_same_invocation: true, execution_started: false });
    expect(r.records.get("execution:" + executionId)?.status).toBe("waiting_capacity");
    expect(r.transport.start).not.toHaveBeenCalled();
    expect(r.billing.filter(item => item.path.endsWith("/reserve"))).toHaveLength(0);

    held.delete("other-invocation");
    const admitted = await r.invoke("/prewarm", { executionId, deadline });
    expect(admitted.status, await admitted.clone().text()).toBe(200);
    expect(r.records.get("execution:" + executionId)?.status).toBe("committed");
    expect(r.transport.start).toHaveBeenCalledOnce();
    expect(r.billing.filter(item => item.path.endsWith("/reserve"))).toHaveLength(1);
  });
  it("stores a bounded encrypted recovery envelope only for revision-bound native capacity waits and erases it at expiry", async () => {
    let now = 2_200_000; vi.spyOn(Date, "now").mockImplementation(() => now);
    const r = runtime({ recoveryStore: true });
    const held = r.capacity.held.get("tenant:tenant") ?? new Map<string, number>();
    held.set("other-invocation", now + 60_000); r.capacity.held.set("tenant:tenant", held);
    const executionId = "recoverable-native-invocation";
    const waiting = await r.invoke("/prewarm", { mainComputer: true, executionId, authorizationRevision: "space:4.project:7", deadline: now + 55_000 });
    expect(waiting.status).toBe(429);
    const record = r.records.get("execution:" + executionId);
    expect(record.recovery).toMatchObject({ expiresAt: now + 10 * 60_000 });
    expect(r.recoveryObjects.size).toBe(1);
    const encrypted = [...r.recoveryObjects.values()][0];
    expect(encrypted).not.toContain("/prewarm");
    expect(encrypted).not.toContain("recoverable-native-invocation");
    expect(record.recovery.authenticatedData).toContain("space:4.project:7");
    expect(r.alarmAt).toBe(record.recovery.expiresAt);

    now = record.recovery.expiresAt;
    await r.alarm();
    expect(r.recoveryObjects.size).toBe(0);
    expect(r.records.get("execution:" + executionId)).toMatchObject({ status: "expired" });
  });
  it("erases a persisted encrypted invocation immediately when its exact capacity waiter is cancelled", async () => {
    const r = runtime({ recoveryStore: true });
    const held = r.capacity.held.get("tenant:tenant") ?? new Map<string, number>();
    held.set("other-invocation", Date.now() + 60_000); r.capacity.held.set("tenant:tenant", held);
    const executionId = "cancel-encrypted-native";
    const scope = { mainComputer: true, executionId, authorizationRevision: "space:4.project:7", deadline: Date.now() + 55_000 };
    expect((await r.invoke("/prewarm", scope)).status).toBe(429);
    expect(r.recoveryObjects.size).toBe(1);
    expect((await r.invoke("/cancel", scope)).status).toBe(200);
    expect(r.recoveryObjects.size).toBe(0);
    expect(r.records.get("execution:" + executionId)).toMatchObject({ status: "cancelled" });
  });
  it("does not claim a hard-cap rejection is queued and permits an exact same-ID retry", async () => {
    const r = runtime();
    r.capacity.markQueueFull();
    const executionId = "capacity-full-1", deadline = Date.now() + 55_000;
    const full = await r.invoke("/prewarm", { executionId, deadline });
    expect(full.status).toBe(429);
    expect(await full.json()).toMatchObject({ status: "capacity_queue_full", error: "container_admission_queue_full",
      retry_same_invocation: true, execution_started: false });
    expect(r.records.get("execution:" + executionId)?.status).toBe("capacity_rejected");
    expect(r.capacity.admissions.size).toBe(0);
    expect(r.records.has("dynamic_capacity")).toBe(false);
    expect(r.transport.start).not.toHaveBeenCalled();
    expect(r.billing.filter(item => item.path.endsWith("/reserve"))).toHaveLength(0);

    const retried = await r.invoke("/prewarm", { executionId, deadline });
    expect(retried.status, await retried.clone().text()).toBe(200);
    expect(r.records.get("execution:" + executionId)?.status).toBe("committed");
  });
  it("cancels the scoped durable capacity waiter without dispatching it", async () => {
    const r = runtime();
    const held = r.capacity.held.get("tenant:tenant") ?? new Map<string, number>();
    held.set("other-invocation", Date.now() + 60_000);
    r.capacity.held.set("tenant:tenant", held);
    const executionId = "capacity-cancel-1", deadline = Date.now() + 55_000;
    const waiting = await r.invoke("/prewarm", { executionId, deadline });
    expect(waiting.status).toBe(429);
    const capacity = r.records.get("dynamic_capacity");
    expect(r.capacity.admissions.get(capacity.holder)?.state).toBe("waiting");
    const cancelled = await r.invoke("/cancel", { executionId, deadline });
    expect(cancelled.status).toBe(200);
    expect(r.capacity.admissions.has(capacity.holder)).toBe(false);
    expect(r.records.get("dynamic_capacity")).toBeUndefined();
    expect(r.transport.start).not.toHaveBeenCalled();
  });
  it("fails closed on unapproved images or subscription limits before allocation", async () => {
    for (const r of [runtime({ cpu: 1, memory: 6144 })]) {
      expect((await r.invoke()).status).toBe(409); expect(r.transport.start).not.toHaveBeenCalled();
      expect(r.billing).toHaveLength(0);
    }
    const r = runtime(); delete r.transport.images.tool; r.transport.images.base = "other";
    expect(await (await r.invoke()).json()).toMatchObject({ error: expect.stringContaining("not_in_deployed_image_map") });
    expect(r.transport.start).not.toHaveBeenCalled();
  });
  it("caps simultaneous tenant allocations under a 24-way start storm and releases after eviction and idle", async () => {
    let now = 1000000; vi.spyOn(Date, "now").mockImplementation(() => now);
    const capacity = capacityService();
    const runtimes = Array.from({ length: 24 }, () => runtime({ capacity }));
    const responses = await Promise.all(runtimes.map(r => r.invoke()));
    expect(responses.filter(r => r.ok)).toHaveLength(1);
    const winner = runtimes[responses.findIndex(r => r.ok)]!;
    expect(capacity.held.get("global")?.size).toBe(1);
    now += 5001; winner.restart(); await winner.alarm();
    expect(winner.transport.destroy).toHaveBeenCalledOnce();
    // Releasing the winner immediately promotes the next durable waiter, so capacity stays occupied.
    expect(capacity.held.get("global")?.size).toBe(1);
    const retried = await runtimes[0]!.invoke();
    expect([200, 429]).toContain(retried.status);
    if (retried.status === 429) expect(await retried.json()).toMatchObject({ status: "waiting_for_capacity", execution_started: false });
  });
  it("restores a same-owner, same-image snapshot after idle and validates provider labels with the empty restored image", async () => {
    let now = 2000000; vi.spyOn(Date, "now").mockImplementation(() => now);
    const r = runtime({ snapshots: true });
    expect((await r.invoke()).ok).toBe(true);
    now += 5001; r.restart(); await r.alarm();
    expect(r.records.get("dynamic_snapshot")?.id).toBe("snapshot-one");
    expect((await r.invoke()).ok).toBe(true);
    expect(r.transport.start).toHaveBeenLastCalledWith(expect.objectContaining({ containerSnapshot: { id: "snapshot-one" } }));
    expect(r.transport.start.mock.calls.at(-1)?.[0].image).toBeUndefined();
    r.setInfo({ image: "", labels: { naelao_owner: "other" } });
    expect((await r.invoke()).ok).toBe(false);
    expect(r.records.has("dynamic_snapshot")).toBe(true);
    expect(await (await r.profile()).json()).toMatchObject({ state: "recovery_required", recovery_error: "dynamic_snapshot_identity_mismatch" });
  });
  it("restores an installed runtime snapshot on a later worker run for the same installation", async () => {
    let now = 2500000; vi.spyOn(Date, "now").mockImplementation(() => now);
    const r = runtime({ snapshots: true });
    expect((await r.invoke("/prewarm", { runId: "worker-run-one" })).status).toBe(200);
    now += 5001; r.restart(); await r.alarm();
    expect(r.records.get("dynamic_snapshot")?.id).toBe("snapshot-one");
    expect((await r.invoke("/prewarm", { runId: "worker-run-two", executionId: "second-execution" })).status).toBe(200);
    expect(r.transport.start).toHaveBeenLastCalledWith(expect.objectContaining({ containerSnapshot: { id: "snapshot-one" } }));
  });
  it("recovers a pending project-main snapshot inventory write before reporting or starting a runtime", async () => {
    let now = 2750000; vi.spyOn(Date, "now").mockImplementation(() => now);
    const r = runtime({ snapshots: true });
    expect((await r.invoke("/prewarm", { mainComputer: true })).status).toBe(200);
    now += 60001; await r.alarm();
    const snapshot = r.records.get("dynamic_snapshot");
    expect(snapshot?.id).toBe("snapshot-one");
    const record = {
      tenantId: "tenant", spaceId: "space", projectId: "project",
      runtimeObjectSha256: await sha256("test-durable-object-id"), snapshotHandleSha256: await sha256(snapshot.id),
      imageSha256: snapshot.imageDigest, allocationGeneration: snapshot.allocationGeneration, sizeBytes: snapshot.sizeBytes,
      createdAt: snapshot.createdAt, expiresAt: snapshot.expiresAt,
    };
    // Model a DO restart after its durable intent was written and the D1 receipt committed, but
    // before the verified local restore pointer replaced the prior value.
    r.records.set("dynamic_snapshot_registry_pending", { snapshot, record });
    r.records.delete("dynamic_snapshot");
    r.restart();

    expect(await (await r.profile()).json()).toMatchObject({ state: "checkpointed", can_restore: true });
    expect(r.records.get("dynamic_snapshot")).toEqual(snapshot);
    expect(r.records.has("dynamic_snapshot_registry_pending")).toBe(false);
    r.transport.start.mockClear();
    expect((await r.invoke("/prewarm", { mainComputer: true, executionId: "recovered-snapshot" })).status).toBe(200);
    expect(r.transport.start).toHaveBeenCalledWith(expect.objectContaining({ containerSnapshot: { id: snapshot.id } }));
  });
  it("fails closed when the pending project-main snapshot inventory cannot be recovered", async () => {
    let now = 2850000; vi.spyOn(Date, "now").mockImplementation(() => now);
    const r = runtime({ snapshots: true });
    expect((await r.invoke("/prewarm", { mainComputer: true })).status).toBe(200);
    now += 60001; await r.alarm();
    const snapshot = r.records.get("dynamic_snapshot");
    expect(snapshot?.id).toBe("snapshot-one");
    r.records.set("dynamic_snapshot_registry_pending", { snapshot, record: {
      tenantId: "tenant", spaceId: "space", projectId: "project",
      runtimeObjectSha256: await sha256("test-durable-object-id"), snapshotHandleSha256: await sha256(snapshot.id),
      imageSha256: snapshot.imageDigest, allocationGeneration: snapshot.allocationGeneration, sizeBytes: snapshot.sizeBytes,
      createdAt: snapshot.createdAt, expiresAt: snapshot.expiresAt,
    } });
    r.records.delete("dynamic_snapshot");
    r.restart(); r.setSnapshotRetentionFails(true); r.transport.start.mockClear();

    expect(await (await r.profile()).json()).toMatchObject({ state: "recovery_required", can_restore: false,
      recovery_error: "dynamic_snapshot_retention_tracking_unavailable", snapshot_retention_tracking_error: "dynamic_snapshot_retention_tracking_unavailable" });
    const response = await r.invoke("/prewarm", { mainComputer: true, executionId: "retention-unavailable" });
    expect(response.status).toBe(409);
    expect(r.transport.start).not.toHaveBeenCalled();
    expect(r.records.has("dynamic_snapshot_registry_pending")).toBe(true);
  });
  it("rejects a project-main snapshot whose generation is not prior to the restoring allocation", async () => {
    let now = 2_900_000; vi.spyOn(Date, "now").mockImplementation(() => now);
    const r = runtime({ snapshots: true });
    expect((await r.invoke("/prewarm", { mainComputer: true })).status).toBe(200);
    now += 60_001;
    await r.alarm();
    const saved = r.records.get("dynamic_snapshot");
    expect(saved?.allocationGeneration).toBe(1);
    r.records.set("dynamic_snapshot", { ...saved, id: "future-generation-snapshot", allocationGeneration: 2 });
    r.restart();

    expect(await (await r.profile()).json()).toMatchObject({ state: "recovery_required", can_restore: false,
      recovery_error: "dynamic_snapshot_generation_ahead" });
    const response = await r.invoke("/prewarm", { mainComputer: true, executionId: "future-generation-restore" });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "Error: dynamic_snapshot_generation_not_prior" });
    expect(r.transport.start).toHaveBeenCalledOnce();
    expect(r.records.get("dynamic_snapshot_restore_error")).toBe("dynamic_snapshot_generation_not_prior");
  });
  it("rejects a different tenant before restoring a saved snapshot", async () => {
    let now = 3000000; vi.spyOn(Date, "now").mockImplementation(() => now);
    const r = runtime({ snapshots: true }); await r.invoke();
    now += 5001; await r.alarm();
    expect(await (await r.invoke("/prewarm", { tenantId: "tenant-two" })).json()).toMatchObject({ error: expect.stringContaining("owner_mismatch") });
    expect(r.transport.start).toHaveBeenCalledOnce();
    expect(r.transport.start).toHaveBeenLastCalledWith(expect.objectContaining({ image }));
    expect(r.transport.start.mock.calls.at(-1)?.[0].containerSnapshot).toBeUndefined();
  });
  it("settles the persisted resource tariff and releases capacity at the allocation deadline", async () => {
    let now = 4000000; vi.spyOn(Date, "now").mockImplementation(() => now);
    const r = runtime(); await r.invoke();
    const meter = r.records.get("container_meter");
    now = meter.expiresAt + 1; r.restart(); await r.alarm();
    const settlement = r.billing.find(v => v.path.endsWith("/settle"));
    expect(settlement.quantity).toBe(Math.ceil(meter.creditsPerHour * (now - meter.allocatedAt) / 3600000));
    expect(r.capacity.held.get("global")?.size).toBe(0);
  });
  it("enforces the global ceiling across different tenants", async () => {
    const capacity = capacityService();
    const runtimes = Array.from({ length: 16 }, () => runtime({ capacity, tier: "enterprise" }));
    const responses = await Promise.all(runtimes.map((r, index) => r.invoke("/prewarm", { tenantId: "tenant-" + index })));
    expect(responses.filter(r => r.ok)).toHaveLength(5);
    expect(capacity.held.get("global")?.size).toBe(5);
  });
  it("releases both capacity slots when the billing hold fails before startup", async () => {
    const r = runtime();
    r.env.BILLING_WORKER.fetch = async () => new Response(null, { status: 503 });
    expect((await r.invoke()).ok).toBe(false);
    expect(r.transport.start).not.toHaveBeenCalled();
    expect(r.capacity.held.get("global")?.size).toBe(0);
    expect(r.capacity.held.get("tenant:tenant")?.size).toBe(0);
  });
  it("fails closed on snapshot restore failure and preserves the previous recovery point", async () => {
    let now = 5000000; vi.spyOn(Date, "now").mockImplementation(() => now);
    const r = runtime({ snapshots: true }); await r.invoke();
    now += 5001; await r.alarm();
    const lastGood = structuredClone(r.records.get("dynamic_snapshot"));
    r.transport.start.mockImplementationOnce(() => { throw new Error("snapshot_expired"); });
    const failed = await r.invoke("/prewarm", { executionId: "restore-failed" });
    expect(failed.status).toBe(409);
    expect(await failed.json()).toMatchObject({ error: "Error: dynamic_snapshot_restore_failed" });
    expect(r.transport.start).toHaveBeenLastCalledWith(expect.objectContaining({ containerSnapshot: { id: "snapshot-one" } }));
    expect(r.transport.start.mock.calls.at(-1)?.[0].image).toBeUndefined();
    expect(r.records.get("dynamic_snapshot")).toEqual(lastGood);
    expect(await (await r.profile()).json()).toMatchObject({ state: "recovery_required", recovery_error: "dynamic_snapshot_restore_failed", can_restore: true });
    expect((await r.invoke("/prewarm", { executionId: "restore-retried" })).status).toBe(200);
    expect(r.records.get("dynamic_snapshot")).toEqual(lastGood);
  });

  it("retains the prior recovery point when a replacement snapshot attempt fails", async () => {
    let now = 5100000; vi.spyOn(Date, "now").mockImplementation(() => now);
    const r = runtime({ snapshots: true }); await r.invoke();
    now += 5001; await r.alarm();
    const lastGood = structuredClone(r.records.get("dynamic_snapshot"));
    expect((await r.invoke("/prewarm", { executionId: "after-restore" })).status).toBe(200);
    r.transport.snapshotContainer.mockRejectedValueOnce(new Error("snapshot_write_failed"));
    now += 5001; await r.alarm();
    expect(r.records.get("dynamic_snapshot")).toEqual(lastGood);
    expect(await (await r.profile()).json()).toMatchObject({ state: "checkpointed", can_restore: true, snapshot_save_error: "dynamic_snapshot_save_failed" });
  });

  it("does not silently start an empty image when a retained snapshot has expired", async () => {
    let now = 5200000; vi.spyOn(Date, "now").mockImplementation(() => now);
    const r = runtime({ snapshots: true }); await r.invoke();
    now += 5001; await r.alarm();
    now += 30 * 24 * 60 * 60 * 1000;
    const result = await r.invoke("/prewarm", { executionId: "expired-restore" });
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ error: "Error: dynamic_snapshot_expired" });
    expect(r.transport.start).toHaveBeenCalledTimes(1);
    expect(r.records.has("dynamic_snapshot")).toBe(true);
    expect(await (await r.profile()).json()).toMatchObject({ state: "recovery_required", can_restore: false, recovery_error: "dynamic_snapshot_expired" });
  });

  it("rejects tampered snapshot provenance metadata and preserves the recovery record", async () => {
    let now = 5250000; vi.spyOn(Date, "now").mockImplementation(() => now);
    const r = runtime({ snapshots: true }); await r.invoke();
    now += 5001; await r.alarm();
    const saved = structuredClone(r.records.get("dynamic_snapshot"));
    r.records.set("dynamic_snapshot", { ...saved, imageDigest: "f".repeat(64) });
    const result = await r.invoke("/prewarm", { executionId: "tampered-snapshot" });
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ error: "Error: dynamic_snapshot_incompatible" });
    expect(r.transport.start).toHaveBeenCalledOnce();
    expect(r.records.get("dynamic_snapshot")).toMatchObject({ id: "snapshot-one", imageDigest: "f".repeat(64) });
    expect(await (await r.profile()).json()).toMatchObject({ state: "recovery_required", can_restore: false, recovery_error: "dynamic_snapshot_incompatible" });
  });

  it("surfaces a restored container readiness failure and keeps its recovery point", async () => {
    let now = 5300000; vi.spyOn(Date, "now").mockImplementation(() => now);
    const r = runtime({ snapshots: true }); await r.invoke();
    now += 5001; await r.alarm();
    const lastGood = structuredClone(r.records.get("dynamic_snapshot"));
    r.setControlReady(false);
    const result = await r.invoke("/prewarm", { executionId: "not-ready", timeoutMs: 15, deadline: now + 15 });
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ error: expect.stringContaining("container_execution_time_limit_exceeded") });
    await new Promise(resolve => setTimeout(resolve, 120));
    expect(r.records.get("dynamic_snapshot")).toEqual(lastGood);
    expect(await (await r.profile()).json()).toMatchObject({ state: "recovery_required", can_restore: true, recovery_error: "dynamic_snapshot_restore_failed" });
  });

  it("keeps the project main computer owner stable across worker runs", async () => {
    const r = runtime();
    const mainScope = { installationId: undefined, installationScope: undefined, image: undefined, dynamicImage: false };
    expect((await r.invoke("/prewarm", { ...mainScope, runId: "main-run-one" })).status).toBe(200);
    const previousOwner = r.records.get("dynamic_selection").owner;
    r.restart();
    expect((await r.invoke("/prewarm", { ...mainScope, runId: "main-run-two", executionId: "main-run-two-exec" })).status).toBe(200);
    expect(r.records.get("dynamic_selection").owner).toBe(previousOwner);
    expect(r.transport.start).toHaveBeenCalledOnce();
  });

  it("does not restore a private runtime snapshot after project erasure or a database rollback", async () => {
    let now = 5500000; vi.spyOn(Date, "now").mockImplementation(() => now);
    const r = runtime({ snapshots: true });
    expect((await r.invoke("/prewarm", { mainComputer: true })).status).toBe(200);
    now += 60001; await r.alarm();
    expect(r.records.get("dynamic_snapshot")?.id).toBe("snapshot-one");
    expect(r.snapshotRetentionWrites.some(sql => sql.includes("INSERT OR IGNORE INTO workspace_runtime_snapshot_retention"))).toBe(true);
    r.restart();
    r.setWorkspaceErased(true);
    const erased = await r.invoke("/prewarm", { executionId: "after-erasure" });
    expect(erased.status).toBe(410);
    expect(await (await r.profile()).json()).toMatchObject({ workspace_erasure_blocked: true, recovery_error: "workspace_erased", can_restore: false });
    expect(r.records.has("dynamic_snapshot")).toBe(false);
    expect(r.snapshotRetentionWrites.some(sql => sql.includes("UPDATE workspace_runtime_snapshot_retention"))).toBe(true);
    r.setWorkspaceErased(false);
    expect((await r.invoke("/prewarm", { executionId: "after-database-restore" })).status).toBe(410);
    expect(r.transport.start).toHaveBeenCalledOnce();
  });
  it("clears local checkpoint pointers after an authenticated project erasure notification", async () => {
    const r = runtime({ snapshots: true, erased: true });
    r.records.set("dynamic_snapshot", { id: "snapshot-1", fingerprint: "f", createdAt: Date.now() });
    r.records.set("dynamic_selection", { image, profile: "lite", owner: "owner", fingerprint: "f", tier: "growth" });
    const response = await r.eraseProject();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ erased: true, runtimeKind: "dynamic_sandbox", localStatePurged: true, providerSnapshotPurge: "not_supported" });
    expect(r.records.has("dynamic_snapshot")).toBe(false);
    expect(r.records.has("dynamic_selection")).toBe(false);
    expect(r.records.get("dynamic_snapshot_erasure_status")).toBe("provider_snapshot_purge_not_supported");
  });
  it("destroys a timed-out dynamic execution and returns its concurrency leases", async () => {
    const r = runtime(); await r.invoke(); r.hangBuild();
    // Leave enough time for auth, policy, and metering setup under a loaded test runner;
    // the mocked build remains pending so this still exercises the execution timeout path.
    const response = await r.invoke("/build", { timeoutMs: 200, deadline: Date.now() + 200 });
    expect(response.ok).toBe(false);
    expect(r.transport.destroy).toHaveBeenCalledOnce();
    expect(r.capacity.held.get("global")?.size).toBe(0);
    expect(r.records.has("dynamic_snapshot")).toBe(false);
  });

  it("serializes idle snapshot/destruction with an arriving execution", async () => {
    let now = 6000000; vi.spyOn(Date, "now").mockImplementation(() => now);
    const r = runtime({ snapshots: true }); await r.invoke();
    let entered!: () => void, release!: (value: { id: string; size: number }) => void;
    const enteredSnapshot = new Promise<void>(resolve => { entered = resolve; });
    r.transport.snapshotContainer.mockImplementationOnce(() => {
      entered(); return new Promise(resolve => { release = resolve; });
    });
    now += 5001; const idle = r.alarm(); await enteredSnapshot;
    const arriving = r.invoke();
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(r.transport.destroy).not.toHaveBeenCalled();
    expect(r.transport.start).toHaveBeenCalledOnce();
    release({ id: "snapshot-two", size: 1 });
    await idle; expect((await arriving).ok).toBe(true);
    expect(r.transport.destroy).toHaveBeenCalledOnce();
    expect(r.transport.start).toHaveBeenCalledTimes(2);
  });

});
