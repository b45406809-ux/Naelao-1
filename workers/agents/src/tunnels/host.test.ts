import { describe, expect, it, vi } from "vitest";
import { createNamedTunnelGateway } from "./host.js";
import type { NamedMachine } from "@naelao/agent-sdk";

function fixture() {
  const identity = { tenantId: "tenant-1", spaceId: "space-1", machineId: "machine-1" };
  const machine = {
    schema: 1, ...identity, name: "workstation", ownerId: "actor-1", status: "active", sequence: 4, keyVersion: 2,
    hardware: { platform: "linux", arch: "x64", cpuCount: 4, memoryBytes: 8192, capabilities: [], models: ["local-model"] },
    grants: [],
  } as NamedMachine;
  const calls: Request[] = [];
  const response = vi.fn(async (request: Request) => {
    calls.push(request);
    if (new URL(request.url).pathname.endsWith("/tunnels")) return Response.json({ machines: [
      machine,
      { ...machine, machineId: "other-tenant-machine", tenantId: "other-tenant" },
      { ...machine, machineId: "revoked", status: "revoked" },
    ] });
    if (new URL(request.url).pathname.endsWith("/tunnel-authority")) return Response.json({ machine });
    if (new URL(request.url).pathname === "/exec") return Response.json({ ok: true, status: "sent", request_id: "request-1" }, { status: 202 });
    if (new URL(request.url).pathname === "/request/status") return Response.json({ ok: true, result: { status: "succeeded" } });
    return Response.json({ connected: true });
  });
  const stub = { fetch: response };
  const namespace = {
    idFromName: vi.fn((name: string) => name),
    get: vi.fn(() => stub),
  };
  const env = { PLATFORM_SECRET: "test-secret", LOCAL_TUNNEL: namespace as never, SPACES_WORKER: { fetch: response } as never };
  const gateway = createNamedTunnelGateway(env, {
    tenantId: identity.tenantId, spaceId: identity.spaceId, actorId: "actor-1", projectId: "project-1",
    runId: () => "run-1", authorize: async () => true,
  });
  return { gateway, machine, calls, response, namespace };
}

describe("named tunnel host gateway", () => {
  it("requires current host authorization and filters registry entries to the active tenant and Space", async () => {
    const f = fixture();
    expect(await f.gateway.list()).toEqual([f.machine]);
    const denied = createNamedTunnelGateway({ ...({ PLATFORM_SECRET: "test-secret", SPACES_WORKER: { fetch: vi.fn() } } as never) }, {
      tenantId: "tenant-1", spaceId: "space-1", actorId: "actor-1", runId: () => "run-1", authorize: async () => false,
    });
    await expect(denied.list()).rejects.toThrow("tunnel_actor_grant_required");
  });

  it("tells a planner, which may list machines but run nothing, whether one is online", async () => {
    const f = fixture();
    const planner = createNamedTunnelGateway({ PLATFORM_SECRET: "test-secret", LOCAL_TUNNEL: f.namespace as never, SPACES_WORKER: { fetch: f.response } as never }, {
      tenantId: "tenant-1", spaceId: "space-1", actorId: "actor-1", runId: () => "run-1", authorize: async () => false, authorizeDiscovery: async () => true,
    });
    const id = "0a1b2c3d-1111-4222-8333-944455556666";
    const named = { ...f.machine, machineId: id };
    f.response.mockImplementationOnce(async () => Response.json({ machine: named }));
    await expect(planner.status(id)).resolves.toEqual({ connected: true });
    await expect(planner.exec({ machine: id, op: "exec", params: {} })).rejects.toThrow("tunnel_actor_grant_required");
  });

  it("pins the actor, project, run, and machine identity when dispatching an operation", async () => {
    const f = fixture();
    const result = await f.gateway.exec({ machine: "workstation", op: "exec", params: { command: "test" }, requestId: "request-1" });
    expect(result).toMatchObject({ ok: true, status: "sent", machine_id: "machine-1", request_id: "request-1" });
    const exec = f.calls.find((request) => new URL(request.url).pathname === "/exec")!;
    const body = await exec.json() as { invocation: Record<string, unknown>; params: Record<string, unknown> };
    expect(body.invocation).toMatchObject({ actorId: "actor-1", projectId: "project-1", runId: "run-1", requestId: "request-1" });
    expect(body.params).toEqual({ command: "test" });
    expect(exec.headers.get("x-naelao-internal-token")).toBeTruthy();
  });

  it("asks for a long job when minutes are given, and says which run can check it (D16.M4.2)", async () => {
    const f = fixture();
    const result = await f.gateway.exec({ machine: "workstation", op: "exec", params: { command: "build" }, jobMinutes: 45 });
    expect(result).toMatchObject({ run_id: "run-1" });
    const body = await f.calls.find((request) => new URL(request.url).pathname === "/exec")!.json() as { invocation: { mode?: string; deadline: number } };
    expect(body.invocation.mode).toBe("job");
    expect(body.invocation.deadline - Date.now()).toBeGreaterThan(28 * 60_000);
    expect(body.invocation.deadline - Date.now()).toBeLessThanOrEqual(29 * 60_000);
  });

  it("reconciles durable requests using the original run identity after the caller resumes", async () => {
    const f = fixture();
    await f.gateway.requestStatus("workstation", "request-1", "original-run");
    const status = f.calls.find(request => new URL(request.url).pathname === "/request/status")!;
    const body = await status.json() as { invocation: Record<string, unknown> };
    expect(body.invocation).toMatchObject({ actorId: "actor-1", projectId: "project-1", runId: "original-run", requestId: "request-1" });
  });

  it("fails closed for missing or ambiguous visible machine aliases", async () => {
    const f = fixture();
    await expect(f.gateway.exec({ machine: "missing", op: "exec", params: {} })).rejects.toThrow("tunnel_named_machine_unavailable");
    const duplicate = { ...f.machine, machineId: "machine-duplicate" } as NamedMachine;
    const ambiguous = createNamedTunnelGateway({
      PLATFORM_SECRET: "test-secret", SPACES_WORKER: { fetch: async () => Response.json({ machines: [f.machine, duplicate] }) } as never,
    }, { tenantId: "tenant-1", spaceId: "space-1", actorId: "actor-1", runId: () => "run-1", authorize: async () => true });
    await expect(ambiguous.status("workstation")).rejects.toThrow("tunnel_named_machine_unavailable");
  });
  it("allows membership-scoped discovery without granting command dispatch", async () => {
    const f = fixture();
    const gateway = createNamedTunnelGateway({ PLATFORM_SECRET: "test-secret", SPACES_WORKER: { fetch: f.response } as never }, {
      tenantId: "tenant-1", spaceId: "space-1", actorId: "actor-1", runId: () => "run-1", authorize: async () => false, authorizeDiscovery: async () => true,
    });
    expect(await gateway.list()).toEqual([f.machine]);
    await expect(gateway.exec({ machine: "workstation", op: "exec", params: { command: "test" } })).rejects.toThrow("actor_grant_required");
  });

  it("looks up a selected UUID directly without enumerating machines", async () => {
    const f = fixture();
    const machine = { ...f.machine, machineId: "e808ba38-8f0a-4c8e-99c9-9f7c5cbbf3f0", hardware: {
      ...f.machine.hardware, modelProfiles: [{ id: "qwen:7b", inputModalities: ["text"], outputModalities: ["text"], contextTokens: 32768, toolCalling: true }],
    } };
    f.response.mockImplementation(async request => {
      f.calls.push(request);
      if (new URL(request.url).pathname.endsWith("/tunnel-authority")) return Response.json({ machine });
      if (new URL(request.url).pathname === "/exec") return Response.json({ ok: true, status: "sent", request_id: "request-1" }, { status: 202 });
      return Response.json({ machines: [] });
    });
    const gateway = createNamedTunnelGateway({ PLATFORM_SECRET: "test-secret", LOCAL_TUNNEL: f.namespace as never, SPACES_WORKER: { fetch: f.response } as never }, {
      tenantId: "tenant-1", spaceId: "space-1", actorId: "actor-1", runId: () => "run-1", authorize: async () => true,
      authorizeDiscovery: async () => false,
    });
    expect(await gateway.lookup(machine.machineId)).toMatchObject({ machineId: machine.machineId, hardware: { modelProfiles: [{ id: "qwen:7b" }] } });
    await gateway.exec({ machine: machine.machineId, op: "inference", params: { model: "qwen:7b" }, requestId: "request-1" });
    expect(f.calls.some(request => new URL(request.url).pathname.endsWith("/tunnels"))).toBe(false);
  });

});
