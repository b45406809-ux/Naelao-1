import type { LocalTunnelDO } from "../do/LocalTunnelDO.js";
import { getDOName } from "@naelao/crypto";
import { assertMachineIdentity } from "@naelao/agent-sdk";
import type { NamedMachine } from "@naelao/agent-sdk";
import { mintInternalToken, upgradeInternalRequest } from "@naelao/http";
import type { LocalTunnelGateway } from "../script-engine/types.js";
import { traced } from "@naelao/tracing";
export async function namedTunnelStub(env: { PLATFORM_SECRET: string; LOCAL_TUNNEL?: DurableObjectNamespace<LocalTunnelDO> | undefined }, identity: { tenantId: string; spaceId: string; machineId: string }): Promise<DurableObjectStub<LocalTunnelDO>> {
  assertMachineIdentity(identity);
  if (!env.LOCAL_TUNNEL) throw new Error("tunnel_mesh_unavailable");
  const key = await getDOName("named-machine", identity.spaceId + ":" + identity.machineId, identity.tenantId, env.PLATFORM_SECRET);
  return env.LOCAL_TUNNEL.get(env.LOCAL_TUNNEL.idFromName(key));
}

/** The host supplies immutable actor/run scope. A command only selects a visible alias. */
export function createNamedTunnelGateway(
  env: { PLATFORM_SECRET: string; LOCAL_TUNNEL?: DurableObjectNamespace<LocalTunnelDO> | undefined; SPACES_WORKER: Fetcher },
  scope: { tenantId: string; spaceId: string; actorId: string; projectId?: string; runId: () => string | undefined; authorize: () => Promise<boolean>; authorizeDiscovery?: () => Promise<boolean> },
): LocalTunnelGateway {
  async function headers() {
    return { "content-type": "application/json", "x-naelao-tenant-id": scope.tenantId,
      "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, scope.tenantId), "x-naelao-user-id": scope.actorId };
  }
  async function list(): Promise<NamedMachine[]> {
    if (!scope.actorId || !await (scope.authorizeDiscovery ?? scope.authorize)()) throw new Error("tunnel_actor_grant_required");
    const response = await traced(env.SPACES_WORKER).fetch(await upgradeInternalRequest(new Request("http://spaces-worker/spaces/" + encodeURIComponent(scope.spaceId) + "/tunnels", { headers: await headers() }), env.PLATFORM_SECRET));
    if (!response.ok) throw new Error("tunnel_registry_access_denied");
    const body = await response.json<{ machines: NamedMachine[] }>();
    return body.machines.filter(machine => machine.tenantId === scope.tenantId && machine.spaceId === scope.spaceId && machine.status === "active");
  }
  async function lookup(machineId: string, authorized = scope.authorize): Promise<NamedMachine> {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(machineId) || !scope.actorId || !await authorized())
      throw new Error("tunnel_actor_grant_required");
    const response = await traced(env.SPACES_WORKER).fetch(await upgradeInternalRequest(new Request(`http://spaces-worker/spaces/${encodeURIComponent(scope.spaceId)}/tunnel-authority`, {
      method: "POST", headers: await headers(),
      body: JSON.stringify({ action: "lookup", tenantId: scope.tenantId, spaceId: scope.spaceId, actorId: scope.actorId, machineId }),
    }), env.PLATFORM_SECRET));
    if (!response.ok) throw new Error("tunnel_named_machine_unavailable");
    const body = await response.json<{ machine?: NamedMachine }>();
    const machine = body.machine;
    if (!machine || machine.tenantId !== scope.tenantId || machine.spaceId !== scope.spaceId || machine.machineId !== machineId || machine.status !== "active")
      throw new Error("tunnel_named_machine_unavailable");
    return machine;
  }
  // Machine ids are server-generated UUIDs. Exact id lookup lets an already selected local
  // inference target remain usable in an air-gapped run without enumerating the Space registry.
  const isMachineId = (alias: string) => /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(alias);
  async function selected(alias: string, authorized = scope.authorize) {
    if (!alias) throw new Error("named_machine_required");
    if (isMachineId(alias)) {
      const machine = await lookup(alias, authorized);
      return { machine, stub: await namedTunnelStub(env, machine) };
    }
    const matches = (await list()).filter(machine => machine.name === alias || machine.machineId === alias);
    if (matches.length !== 1) throw new Error("tunnel_named_machine_unavailable");
    const machine = matches[0]!;
    return { machine, stub: await namedTunnelStub(env, machine) };
  }
  async function call(machineName: string, path: string, op?: string, params?: Record<string, unknown>, requestId: string = crypto.randomUUID(), originalRunId?: string, more: { jobMinutes?: number | undefined; page?: number | undefined } = {}) {
    if (!await scope.authorize()) throw new Error("tunnel_actor_grant_required");
    const runId = originalRunId ?? scope.runId();
    if (!runId) throw new Error("tunnel_run_scope_required");
    // For a command to a machine id, the hub does the live authority lookup (space, tenant, membership, machine,
    // grant) right before it sends; asking here as well only added a round trip (D16.8.9). Status and cancel keep
    // this lookup: the hub does not repeat it for them.
    const { machine, stub } = path === "/exec" && isMachineId(machineName)
      ? { machine: { machineId: machineName }, stub: await namedTunnelStub(env, { tenantId: scope.tenantId, spaceId: scope.spaceId, machineId: machineName }) }
      : await selected(machineName);
    const response = await traced(stub).fetch(await upgradeInternalRequest(new Request("https://tunnel" + path, { method: "POST", headers: await headers(),
      body: JSON.stringify({ op, params, ...(more.page !== undefined ? { page: more.page } : {}), invocation: { actorId: scope.actorId, projectId: scope.projectId, runId, requestId,
        // A minute short of the hub's 30, so clock drift between workers cannot push a job over it.
        deadline: Date.now() + (more.jobMinutes !== undefined ? Math.min(29, Math.max(1, more.jobMinutes)) * 60000 : 60000),
        ...(more.jobMinutes !== undefined ? { mode: "job" } : {}) } }) }), env.PLATFORM_SECRET));
    const value = await response.json<{ ok: boolean; status?: string; request_id?: string; result?: unknown; error?: string }>();
    // A 202 is an accepted request with its durable ID, not a completed command.
    return { ...value, machine_id: machine.machineId, request_id: value.request_id ?? requestId,
      // A job is checked from a later turn, and the hub only answers the run that started it.
      ...(more.jobMinutes !== undefined ? { run_id: runId } : {}) };
  }
  return {
    list,
    lookup,
    exec: ({ machine, op, params, requestId, jobMinutes }) => call(machine, "/exec", op, params, requestId, undefined, { jobMinutes }),
    status: async machineName => {
      // Whether a computer is online is part of finding it, so a planner that may list machines may ask. Without
      // this a planner, which runs no commands itself, was told every connected computer was offline.
      const { stub } = await selected(machineName, scope.authorizeDiscovery ?? scope.authorize);
      const response = await traced(stub).fetch(await upgradeInternalRequest(new Request("https://tunnel/status", { headers: await headers() }), env.PLATFORM_SECRET));
      if (!response.ok) throw new Error("tunnel_status_unavailable");
      return response.json<{ connected: boolean }>();
    },
    requestStatus: (machine, requestId, originalRunId, page) => call(machine, "/request/status", undefined, undefined, requestId, originalRunId, { page }),
    cancel: (machine, requestId) => call(machine, "/cancel", undefined, undefined, requestId),
  };
}
