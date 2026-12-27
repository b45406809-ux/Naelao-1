import { describe, expect, it, vi } from "vitest";

// D09.M8.3: each Workflow replayed over its stored step results repeats no effect and ends the same way.
vi.mock("cloudflare:workers", () => ({ WorkflowEntrypoint: class { constructor(_ctx: unknown, public env: unknown) {} } }));
const { DunningWorkflow } = await import("./DunningWorkflow.js");
const { QueueHealthWorkflow } = await import("./QueueHealthWorkflow.js");
const { SpaceProvisioningWorkflow } = await import("./SpaceProvisioningWorkflow.js");
const { KbIngestionWorkflow } = await import("./KbIngestionWorkflow.js");
const { DataErasureWorkflow } = await import("./DataErasureWorkflow.js");

function fakeStep() {
  const memo = new Map<string, unknown>();
  const names: string[] = [];
  return {
    names,
    async do(name: string, config: unknown, work?: () => Promise<unknown>) {
      names.push(name);
      if (memo.has(name)) return memo.get(name);
      const value = await ((work ?? config) as () => Promise<unknown>)();
      memo.set(name, value);
      return value;
    },
    async sleep(name: string) { names.push(name); },
  };
}

/** A D1 that records every statement and answers from `answer`. */
function fakeDb(answer: (sql: string) => { first?: unknown; all?: unknown[]; changes?: number }) {
  const statements: string[] = [];
  const prepare = (sql: string) => {
    const statement = {
      bind: () => statement,
      first: async () => { statements.push(sql); return answer(sql).first ?? null; },
      all: async () => { statements.push(sql); return { results: answer(sql).all ?? [] }; },
      run: async () => { statements.push(sql); return { meta: { changes: answer(sql).changes ?? 1 } }; },
    };
    return statement;
  };
  return { statements, db: { prepare, batch: async (list: Array<{ run: () => Promise<unknown> }>) => Promise.all(list.map((s) => s.run())) } };
}

/** Runs twice over one step store; returns the effect count after each. */
async function replay(Workflow: new (ctx: never, env: never) => { run(event: never, step: never): Promise<unknown> }, env: unknown, payload: unknown, effects: () => number) {
  const workflow = new Workflow({} as never, env as never);
  const step = fakeStep();
  const first = await workflow.run({ payload } as never, step as never);
  const after = effects();
  const firstNames = [...step.names];
  const second = await workflow.run({ payload } as never, step as never);
  expect(second).toEqual(first);
  expect(step.names.slice(firstNames.length)).toEqual(firstNames);
  expect(effects()).toBe(after);
  return { after, names: firstNames };
}

describe("Workflows replay without repeating effects", () => {
  it("Dunning", async () => {
    const send = vi.fn(async () => undefined);
    const { db } = fakeDb((sql) => sql.includes("FROM subscriptions")
      ? { first: { status: "past_due", provider_event_at: null } }
      : { all: [{ id: "u1", email: "payer@example.com" }] });
    const result = await replay(DunningWorkflow as never, { PLATFORM_DB: db, NOTIFICATIONS_QUEUE: { send } },
      { scope: "platform_subscription", orgId: "o1", provider: "whop", subscriptionId: "s1", providerEventId: "e1", providerUpdatedAt: "2026-12-01T00:00:00Z" },
      () => send.mock.calls.length);
    expect(result.after).toBe(1);
  });

  it("QueueHealth without credentials records unknown once", async () => {
    const { db, statements } = fakeDb(() => ({}));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await replay(QueueHealthWorkflow as never, { PLATFORM_DB: db }, { triggeredAt: "2026-12-27T00:00:00Z" }, () => statements.length);
    expect(result.after).toBeGreaterThan(0);
    expect(result.names).toEqual(["persist-queue-health-and-operator-alerts"]);
  });

  it("SpaceProvisioning", async () => {
    const send = vi.fn(async () => undefined);
    const fetch = vi.fn(async () => Response.json({ ok: true }));
    const { db } = fakeDb((sql) => sql.includes("FROM subscriptions") ? { first: { id: "sub", status: "active" } }
      : { first: { id: "s1", status: "provisioning" } });
    const result = await replay(SpaceProvisioningWorkflow as never, { PLATFORM_DB: db, EVENTS_QUEUE: { send }, SPACES_WORKER: { fetch } },
      { spaceId: "s1", tenantId: "o1", orgId: "o1", spaceTypeId: "launchpad" }, () => send.mock.calls.length + fetch.mock.calls.length);
    expect(result.after).toBe(2);
    expect(result.names).toContain("emit-event");
  });

  it("KbIngestion", async () => {
    const text = "Naelao stores this document.";
    const del = vi.fn(async () => undefined);
    const fetch = vi.fn(async () => Response.json({ ok: true }));
    const result = await replay(KbIngestionWorkflow as never,
      { PLATFORM_SECRET: "secret", KB_BUCKET: { get: async () => ({ size: text.length, etag: "v1", text: async () => text }), delete: del }, KNOWLEDGE_WORKER: { fetch } },
      { docId: "d1", spaceId: "s1", tenantId: "o1", projectId: "p1", r2Key: "staging/o1/s1/p1/d1/original", title: "Guide", contentType: "text" },
      () => fetch.mock.calls.length + del.mock.calls.length);
    // processing, total chunks, one batch, indexed, then the staged file is deleted.
    expect(result.after).toBe(5);
  });

  it("DataErasure: a request no longer pending does nothing", async () => {
    const { db, statements } = fakeDb(() => ({}));
    const result = await replay(DataErasureWorkflow as never, { PLATFORM_DB: db }, { orgId: "o1", requestedBy: "u1", reason: "owner asked", requestId: "r1" }, () => statements.length);
    expect(result).toEqual({ after: 1, names: ["verify-erasure-request"] });
  });
});
