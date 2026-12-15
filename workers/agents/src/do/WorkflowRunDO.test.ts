import { describe, expect, it, vi } from "vitest";
import type { DurableWorkflowIdentity, WorkflowCheckpointPointer } from "@naelao/agent-sdk";
import { readWorkflowGrant } from "../workflows/workflow-host.js";
import type { WorkflowJournalRecord } from "../workflows/workflow-state.js";
import { WorkflowRunDO } from "./WorkflowRunDO.js";

const { dynamicBinding } = vi.hoisted(() => ({ dynamicBinding: { create: undefined as unknown, get: undefined as unknown } }));
vi.mock("@cloudflare/dynamic-workflows", () => ({ wrapWorkflowBinding: () => dynamicBinding }));

function harness() {
  const values = new Map<string, unknown>();
  const artifacts = new Set<string>();
  const alarms: number[] = [];
  let member = true;
  let tenantActive = true;
  const storage = {
    async get<T>(key: string) { return values.get(key) as T | undefined; },
    async put<T>(key: string, value: T) { values.set(key, value); },
    async list({ prefix, limit = 1000 }: { prefix?: string; limit?: number }) { return new Map([...values].filter(([key]) => !prefix || key.startsWith(prefix)).slice(0, limit)); },
    async delete(keys: string[] | string) { for (const key of Array.isArray(keys) ? keys : [keys]) values.delete(key); },
    async transaction<T>(callback: (storage: typeof storage) => Promise<T>) { return callback(storage); },
    async setAlarm(value: number) { alarms.push(value); },
    async deleteAlarm() { alarms.push(0); },
  };
  const bucket = {
    async get(key: string) {
      if (!key.startsWith("spaces/space-a/agents/agent-a/")) return null;
      return { size: 7, async text() { return "fixture"; } };
    },
    async list({ prefix }: { prefix: string }) { return { objects: [...artifacts].filter((key) => key.startsWith(prefix)).map((key) => ({ key, size: 1 })), truncated: false }; },
    async delete(keys: string[]) { for (const key of keys) artifacts.delete(key); },
  };
  const env: Record<string, any> = {
    PLATFORM_SECRET: "workflow-run-test-secret",
    PLATFORM_DB: {
      prepare() { return { bind() { return { first: async () => tenantActive ? { id: "space-a" } : null }; } }; },
    },
    SCRIPTS_R2: bucket,
    SPACES_WORKER: { async fetch() { return Response.json({ data: member ? [{ user_id: "actor-a", role: "owner" }] : [] }); } },
  };
  let instance = new WorkflowRunDO({ storage } as never, env as never);
  return {
    get instance() { return instance; },
    restart() { instance = new WorkflowRunDO({ storage } as never, env as never); },
    storage,
    env,
    values,
    artifacts,
    alarms,
    revoke() { member = false; },
    suspendTenant() { tenantActive = false; },
  };
}

describe("WorkflowRunDO persisted authorization", () => {
  it("claims an agent turn once across duplicate workflow delivery and Durable Object restart", async () => {
    const h = harness();
    const identity = {
      schema: 1, runId: "run-agent-once", tenantId: "tenant-a", spaceId: "space-a", actorId: "actor-a", agentId: "agent-a",
      grantVersion: "pending", codeDigest: "a".repeat(64), codeKey: "workflow-code/tenant-a/space-a/code-agent-once",
      startKey: "start-agent-once", expiresAt: Date.now() + 300_000, workflowClass: "ephemeral_task", capabilities: [],
    } as DurableWorkflowIdentity;
    identity.grantVersion = (await readWorkflowGrant(h.env as never, identity)).version;
    await h.instance.initialize(identity, {
      schema: 1, r2_key: "workflow-artifacts/tenant-a/space-a/run-agent-once/input.json", sha256: "b".repeat(64), bytes: 2,
    }, {});

    await expect(h.instance.claimAgentRun(identity.runId, "task-once")).resolves.toBe(true);
    h.restart();
    await expect(h.instance.claimAgentRun(identity.runId, "task-once")).resolves.toBe(false);
    expect(h.values.get("effect:agent-run")).toMatchObject({ key: "agent-run", operation: "agent.run", status: "prepared" });
  });

  it("persists initialization and rejects resumed work after its membership grant is revoked", async () => {
    const h = harness();
    const identity = {
      schema: 1, runId: "run-a", tenantId: "tenant-a", spaceId: "space-a", actorId: "actor-a", agentId: "agent-a",
      grantVersion: "pending", codeDigest: "a".repeat(64), codeKey: "workflow-code/tenant-a/space-a/code-a",
      startKey: "start-a", expiresAt: Date.now() + 300_000, workflowClass: "ephemeral_task", capabilities: [],
    } as DurableWorkflowIdentity;
    identity.grantVersion = (await readWorkflowGrant(h.env as never, identity)).version;
    const input: WorkflowCheckpointPointer = {
      schema: 1, r2_key: "workflow-artifacts/tenant-a/space-a/run-a/input.json", sha256: "b".repeat(64), bytes: 2,
    };
    await h.instance.initialize(identity, input, {});
    expect((await h.instance.existing())?.status).toBe("queued");
    expect(h.alarms).toEqual([identity.expiresAt]);
    h.revoke();
    await expect(h.instance.authorize("run-a")).rejects.toThrow("workflow_membership_revoked");
    await expect(h.instance.authorize("another-run")).rejects.toThrow("workflow_run_scope_mismatch");
  });

  it("reuses a passed grant check briefly for step bookkeeping but never for a fresh check", async () => {
    const h = harness();
    const identity = {
      schema: 1, runId: "run-cache", tenantId: "tenant-a", spaceId: "space-a", actorId: "actor-a", agentId: "agent-a",
      grantVersion: "pending", codeDigest: "a".repeat(64), codeKey: "workflow-code/tenant-a/space-a/code-cache",
      startKey: "start-cache", expiresAt: Date.now() + 300_000, workflowClass: "ephemeral_task", capabilities: [],
    } as DurableWorkflowIdentity;
    identity.grantVersion = (await readWorkflowGrant(h.env as never, identity)).version;
    await h.instance.initialize(identity, {
      schema: 1, r2_key: "workflow-artifacts/tenant-a/space-a/run-cache/input.json", sha256: "b".repeat(64), bytes: 2,
    }, {});
    await h.instance.authorize("run-cache");
    h.revoke();
    await expect(h.instance.authorize("run-cache")).resolves.toMatchObject({ runId: "run-cache" });
    await expect(h.instance.authorize("run-cache", true)).rejects.toThrow("workflow_membership_revoked");
    await expect(h.instance.authorize("run-cache")).rejects.toThrow("workflow_membership_revoked");
  });

  it("revokes durable workflow authorization after tenant suspension", async () => {
    const h = harness();
    const identity = {
      schema: 1, runId: "run-suspended", tenantId: "tenant-a", spaceId: "space-a", actorId: "actor-a", agentId: "agent-a",
      grantVersion: "pending", codeDigest: "a".repeat(64), codeKey: "workflow-code/tenant-a/space-a/code-suspended",
      startKey: "start-suspended", expiresAt: Date.now() + 300_000, workflowClass: "ephemeral_task", capabilities: [],
    } as DurableWorkflowIdentity;
    identity.grantVersion = (await readWorkflowGrant(h.env as never, identity)).version;
    await h.instance.initialize(identity, {
      schema: 1, r2_key: "workflow-artifacts/tenant-a/space-a/run-suspended/input.json", sha256: "b".repeat(64), bytes: 2,
    }, {});

    h.suspendTenant();
    await expect(h.instance.authorize(identity.runId)).rejects.toThrow("workflow_tenant_suspended");
  });

  it("still lets the authorized owner cancel a workflow after tenant suspension", async () => {
    const h = harness();
    const identity = {
      schema: 1, runId: "run-cancel", tenantId: "tenant-a", spaceId: "space-a", actorId: "actor-a", agentId: "agent-a",
      grantVersion: "pending", codeDigest: "a".repeat(64), codeKey: "workflow-code/tenant-a/space-a/code-cancel",
      startKey: "start-cancel", expiresAt: Date.now() + 300_000, workflowClass: "ephemeral_task", capabilities: [],
    } as DurableWorkflowIdentity;
    identity.grantVersion = (await readWorkflowGrant(h.env as never, identity)).version;
    await h.instance.initialize(identity, {
      schema: 1, r2_key: "workflow-artifacts/tenant-a/space-a/run-cancel/input.json", sha256: "b".repeat(64), bytes: 2,
    }, {});

    h.suspendTenant();
    await h.instance.cancel("actor-a");
    expect((await h.instance.existing())?.status).toBe("cancelled");
  });

  it("releases a reserved budget instead of launching after suspension races reservation", async () => {
    const h = harness();
    const identity = {
      schema: 1, runId: "run-launch-race", tenantId: "tenant-a", spaceId: "space-a", actorId: "actor-a", agentId: "agent-a",
      grantVersion: "pending", codeDigest: "a".repeat(64), codeKey: "workflow-code/tenant-a/space-a/code-launch-race",
      startKey: "start-launch-race", expiresAt: Date.now() + 300_000, workflowClass: "ephemeral_task", capabilities: [],
    } as DurableWorkflowIdentity;
    identity.grantVersion = (await readWorkflowGrant(h.env as never, identity)).version;
    await h.instance.initialize(identity, {
      schema: 1, r2_key: "workflow-artifacts/tenant-a/space-a/run-launch-race/input.json", sha256: "b".repeat(64), bytes: 2,
    }, { budgetCredits: 5 });
    const create = vi.fn();
    const billingPaths: string[] = [];
    h.env.AGENT_SCRIPT_WORKFLOW = { create, get: vi.fn() };
    h.env.BILLING_WORKER = { async fetch(request: Request) {
      const path = new URL(request.url).pathname;
      billingPaths.push(path);
      if (path.endsWith("/reserve")) h.suspendTenant();
      return Response.json({ ok: true });
    } };

    await expect(h.instance.launch()).rejects.toThrow("workflow_tenant_suspended");
    expect(create).not.toHaveBeenCalled();
    expect(billingPaths).toContain("/internal/workflows/budget/release");
    expect((await h.instance.existing())?.status).toBe("queued");
  });

  it("does not restart a failed workflow after suspension races retry reservation", async () => {
    const h = harness();
    const identity = {
      schema: 1, runId: "run-retry-race", tenantId: "tenant-a", spaceId: "space-a", actorId: "actor-a", agentId: "agent-a",
      grantVersion: "pending", codeDigest: "a".repeat(64), codeKey: "workflow-code/tenant-a/space-a/code-retry-race",
      startKey: "start-retry-race", expiresAt: Date.now() + 300_000, workflowClass: "ephemeral_task", capabilities: [],
    } as DurableWorkflowIdentity;
    identity.grantVersion = (await readWorkflowGrant(h.env as never, identity)).version;
    await h.instance.initialize(identity, {
      schema: 1, r2_key: "workflow-artifacts/tenant-a/space-a/run-retry-race/input.json", sha256: "b".repeat(64), bytes: 2,
    }, { budgetCredits: 5 });
    await h.instance.finish(identity.runId, "failed", "prior failure");
    const restart = vi.fn();
    h.env.AGENT_SCRIPT_WORKFLOW = { create: vi.fn(), get: vi.fn(() => ({ restart })) };
    const billingPaths: string[] = [];
    h.env.BILLING_WORKER = { async fetch(request: Request) {
      const path = new URL(request.url).pathname;
      billingPaths.push(path);
      if (path.endsWith("/reserve")) h.suspendTenant();
      return Response.json({ ok: true });
    } };

    await expect(h.instance.retry("actor-a")).rejects.toThrow("workflow_tenant_suspended");
    expect(restart).not.toHaveBeenCalled();
    expect(billingPaths).toContain("/internal/workflows/budget/release");
    expect((await h.instance.existing())?.status).toBe("failed");
  });

  it("terminates a provider workflow if suspension races a retry restart", async () => {
    const h = harness();
    const identity = {
      schema: 1, runId: "run-restart-race", tenantId: "tenant-a", spaceId: "space-a", actorId: "actor-a", agentId: "agent-a",
      grantVersion: "pending", codeDigest: "a".repeat(64), codeKey: "workflow-code/tenant-a/space-a/code-restart-race",
      startKey: "start-restart-race", expiresAt: Date.now() + 300_000, workflowClass: "ephemeral_task", capabilities: [],
    } as DurableWorkflowIdentity;
    identity.grantVersion = (await readWorkflowGrant(h.env as never, identity)).version;
    await h.instance.initialize(identity, {
      schema: 1, r2_key: "workflow-artifacts/tenant-a/space-a/run-restart-race/input.json", sha256: "b".repeat(64), bytes: 2,
    }, { budgetCredits: 5 });
    await h.instance.finish(identity.runId, "failed", "prior failure");
    const terminate = vi.fn(async () => undefined);
    const restart = vi.fn(async () => { h.suspendTenant(); });
    h.env.AGENT_SCRIPT_WORKFLOW = { create: vi.fn(), get: vi.fn(() => ({ restart, terminate, async status() { return { status: "running" }; } })) };
    h.env.BILLING_WORKER = { async fetch() { return Response.json({ ok: true }); } };

    await expect(h.instance.retry("actor-a")).rejects.toThrow("workflow_tenant_suspended");
    expect(restart).toHaveBeenCalledOnce();
    expect(terminate).toHaveBeenCalledOnce();
    expect((await h.instance.existing())?.status).toBe("failed");
  });

  it("terminates a provider workflow if suspension races workflow creation", async () => {
    const h = harness();
    const identity = {
      schema: 1, runId: "run-provider-race", tenantId: "tenant-a", spaceId: "space-a", actorId: "actor-a", agentId: "agent-a",
      grantVersion: "pending", codeDigest: "a".repeat(64), codeKey: "workflow-code/tenant-a/space-a/code-provider-race",
      startKey: "start-provider-race", expiresAt: Date.now() + 300_000, workflowClass: "ephemeral_task", capabilities: [],
    } as DurableWorkflowIdentity;
    identity.grantVersion = (await readWorkflowGrant(h.env as never, identity)).version;
    await h.instance.initialize(identity, {
      schema: 1, r2_key: "workflow-artifacts/tenant-a/space-a/run-provider-race/input.json", sha256: "b".repeat(64), bytes: 2,
    }, { budgetCredits: 5 });
    const terminate = vi.fn(async () => undefined);
    const create = vi.fn(async () => { h.suspendTenant(); });
    const getWorkflow = vi.fn(() => ({ terminate, async status() { return { status: "running" }; } }));
    dynamicBinding.create = create;
    dynamicBinding.get = getWorkflow;
    h.env.AGENT_SCRIPT_WORKFLOW = {
      create: vi.fn(), get: getWorkflow,
    };
    h.env.BILLING_WORKER = { async fetch() { return Response.json({ ok: true }); } };

    expect(await h.instance.existing()).toMatchObject({ status: "queued", launched: false });
    const launch = h.instance.launch();
    await expect(launch).rejects.toThrow("workflow_tenant_suspended");
    expect(create).toHaveBeenCalledOnce();
    expect(terminate).toHaveBeenCalledOnce();
    expect((await h.instance.existing())?.status).toBe("failed");
  });

  it("keeps a failed run retryable when budget reservation is unavailable", async () => {
    const h = harness();
    const identity = {
      schema: 1, runId: "run-a", tenantId: "tenant-a", spaceId: "space-a", actorId: "actor-a", agentId: "agent-a",
      grantVersion: "pending", codeDigest: "a".repeat(64), codeKey: "workflow-code/tenant-a/space-a/code-a",
      startKey: "start-a", expiresAt: Date.now() + 300_000, workflowClass: "ephemeral_task", capabilities: [],
    } as DurableWorkflowIdentity;
    identity.grantVersion = (await readWorkflowGrant(h.env as never, identity)).version;
    const input: WorkflowCheckpointPointer = {
      schema: 1, r2_key: "workflow-artifacts/tenant-a/space-a/run-a/input.json", sha256: "b".repeat(64), bytes: 2,
    };
    await h.instance.initialize(identity, input, { budgetCredits: 5 });
    await h.instance.finish("run-a", "failed", "prior failure");
    h.env.AGENT_SCRIPT_WORKFLOW = { async get() { throw new Error("must_not_start_before_reservation"); } };
    h.env.BILLING_WORKER = { async fetch() { return new Response("unavailable", { status: 503 }); } };

    await expect(h.instance.retry("actor-a")).rejects.toThrow("workflow budget reservation failed (503)");
    expect((await h.instance.existing())?.status).toBe("failed");
  });

  it("settles measured workflow usage on failure instead of releasing the whole reservation", async () => {
    const h = harness();
    const identity = {
      schema: 1, runId: "run-a", tenantId: "tenant-a", spaceId: "space-a", actorId: "actor-a", agentId: "agent-a",
      grantVersion: "pending", codeDigest: "a".repeat(64), codeKey: "workflow-code/tenant-a/space-a/code-a",
      startKey: "start-a", reservationId: "reservation-a", expiresAt: Date.now() + 300_000, workflowClass: "ephemeral_task", capabilities: [],
    } as DurableWorkflowIdentity;
    identity.grantVersion = (await readWorkflowGrant(h.env as never, identity)).version;
    await h.instance.initialize(identity, {
      schema: 1, r2_key: "workflow-artifacts/tenant-a/space-a/run-a/input.json", sha256: "b".repeat(64), bytes: 2,
    }, { budgetCredits: 5 });
    const requests: Array<{ path: string; body: unknown }> = [];
    h.env.BILLING_WORKER = { async fetch(request: Request) {
      requests.push({ path: new URL(request.url).pathname, body: await request.json() });
      return Response.json({ ok: true });
    } };

    await h.instance.finish("run-a", "failed", "workflow failed");
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ path: "/internal/workflows/budget/settle", body: { reservation_id: "reservation-a", quantity: 0 } });
  });

  for (const [label, flag, held, expected] of [["flag off", undefined, 5, 1], ["flag on", "true", 5, 4], ["flag on, capped at hold", "true", 3, 3]] as const) {
    it("settles run credits with priced resource units: " + label, async () => {
      const h = harness();
      const identity = {
        schema: 1, runId: "run-a", tenantId: "tenant-a", spaceId: "space-a", actorId: "actor-a", agentId: "agent-a",
        grantVersion: "pending", codeDigest: "a".repeat(64), codeKey: "workflow-code/tenant-a/space-a/code-a",
        startKey: "start-a", reservationId: "reservation-a", expiresAt: Date.now() + 300_000, workflowClass: "ephemeral_task", capabilities: [],
      } as DurableWorkflowIdentity;
      identity.grantVersion = (await readWorkflowGrant(h.env as never, identity)).version;
      await h.instance.initialize(identity, {
        schema: 1, r2_key: "workflow-artifacts/tenant-a/space-a/run-a/input.json", sha256: "b".repeat(64), bytes: 2,
      }, { budgetCredits: held });
      h.values.set("run", { ...(h.values.get("run") as WorkflowJournalRecord), status: "running", usedCredits: 1,
        resourceUnits: { invocations: 101, jobUnits: 1, bytes: 0 } });
      (h.env as { EXTENSION_RESOURCE_PRICING_ENABLED?: string }).EXTENSION_RESOURCE_PRICING_ENABLED = flag;
      const requests: Array<{ path: string; body: unknown }> = [];
      h.env.BILLING_WORKER = { async fetch(request: Request) {
        requests.push({ path: new URL(request.url).pathname, body: await request.json() });
        return Response.json({ ok: true });
      } };
      await h.instance.finish("run-a", "failed", "workflow failed");
      expect(requests[0]).toMatchObject({ path: "/internal/workflows/budget/settle", body: { reservation_id: "reservation-a", quantity: expected } });
    });
  }

  it("settles the reserved ceiling when an in-flight external effect becomes stale and indeterminate", async () => {
    const h = harness();
    const identity = {
      schema: 1, runId: "run-a", tenantId: "tenant-a", spaceId: "space-a", actorId: "actor-a", agentId: "agent-a",
      grantVersion: "pending", codeDigest: "a".repeat(64), codeKey: "workflow-code/tenant-a/space-a/code-a",
      startKey: "start-a", reservationId: "reservation-a", expiresAt: Date.now() + 300_000, workflowClass: "ephemeral_task", capabilities: [],
    } as DurableWorkflowIdentity;
    identity.grantVersion = (await readWorkflowGrant(h.env as never, identity)).version;
    await h.instance.initialize(identity, {
      schema: 1, r2_key: "workflow-artifacts/tenant-a/space-a/run-a/input.json", sha256: "b".repeat(64), bytes: 2,
    }, { budgetCredits: 5 });
    h.values.set("run", { ...(h.values.get("run") as WorkflowJournalRecord), status: "running", activeEffects: ["effect-a"] });
    h.values.set("effect:effect-a", { key: "effect-a", operation: "agent.run", inputDigest: "digest", status: "prepared", startedAt: Date.now() - 120_000 });
    const requests: Array<{ path: string; body: unknown }> = [];
    h.env.BILLING_WORKER = { async fetch(request: Request) {
      requests.push({ path: new URL(request.url).pathname, body: await request.json() });
      return Response.json({ ok: true });
    } };

    await h.instance.finish("run-a", "failed", "workflow failed");
    expect(h.values.get("effect:effect-a")).toMatchObject({ status: "indeterminate" });
    expect(requests[0]).toMatchObject({ path: "/internal/workflows/budget/settle", body: { reservation_id: "reservation-a", quantity: 5 } });
  });

  it("deletes run artifacts at expiry while retaining an expired replay tombstone", async () => {
    vi.useFakeTimers();
    try {
      const h = harness();
      const expiresAt = Date.now() + 100;
      const identity = {
        schema: 1, runId: "run-a", tenantId: "tenant-a", spaceId: "space-a", actorId: "actor-a", agentId: "agent-a",
        grantVersion: "pending", codeDigest: "a".repeat(64), codeKey: "workflow-code/tenant-a/space-a/code-a",
        startKey: "start-a", expiresAt, workflowClass: "ephemeral_task", capabilities: [],
      } as DurableWorkflowIdentity;
      identity.grantVersion = (await readWorkflowGrant(h.env as never, identity)).version;
      const input: WorkflowCheckpointPointer = { schema: 1, r2_key: "workflow-artifacts/tenant-a/space-a/run-a/input.json", sha256: "b".repeat(64), bytes: 2 };
      h.artifacts.add(input.r2_key);
      h.artifacts.add("workflow-artifacts/tenant-a/space-a/run-a/step.json");
      h.values.set("effect:old-step", { key: "old-step", status: "committed" });
      await h.instance.initialize(identity, input, {});
      await vi.advanceTimersByTimeAsync(101);

      await h.instance.alarm();
      expect(h.artifacts.size).toBe(0);
      expect(h.values.has("effect:old-step")).toBe(false);
      expect((await h.instance.existing())?.status).toBe("expired");
      await expect(h.instance.authorize("run-a")).rejects.toThrow("workflow_expired");
    } finally {
      vi.useRealTimers();
    }
  });
});
