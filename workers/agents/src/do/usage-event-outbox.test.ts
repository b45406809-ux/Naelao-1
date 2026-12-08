import { describe, expect, it, vi } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim";
import { enqueueUsageEvent, flushUsageEventOutbox, initUsageEventOutbox } from "./usage-event-outbox";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";

describe("billing usage event outbox", () => {
  it("retries failed delivery and marks an idempotent event delivered once accepted", async () => {
    const storage = createDOStorage();
    initUsageEventOutbox(storage.sql as never);
    const event = { event_type: "llm_tokens", schema_version: 2, idempotency_key: "run:one", quantity: 4,
      input_tokens: 3, output_tokens: 1, cached_input_tokens: 2, cost_usd: 0.00001 };
    enqueueUsageEvent(storage.sql as never, "tenant-a", event, 1_000);
    enqueueUsageEvent(storage.sql as never, "tenant-a", event, 1_000);
    let calls = 0;
    const failed = await flushUsageEventOutbox(storage.sql as never, async () => { calls++; throw new Error("billing_unavailable"); }, 1_000);
    expect(failed).toMatchObject({ delivered: 0, failed: 1, nextAttemptAt: 11_000 });
    const early = await flushUsageEventOutbox(storage.sql as never, async () => { calls++; }, 10_999);
    expect(early).toMatchObject({ delivered: 0, failed: 0, nextAttemptAt: 11_000 });
    const retried = await flushUsageEventOutbox(storage.sql as never, async (payload, tenant) => {
      calls++;
      expect(tenant).toBe("tenant-a");
      expect(payload).toEqual(event);
    }, 11_000);
    expect(retried).toMatchObject({ delivered: 1, failed: 0, nextAttemptAt: null });
    expect(calls).toBe(2);
    expect(storage.sql.exec("SELECT status,attempts FROM billing_usage_event_outbox").toArray()).toEqual([{ status: "delivered", attempts: 2 }]);
  });

  it("retains an enqueued row across storage reinitialization and delivers after three failures", async () => {
    const storage = createDOStorage();
    initUsageEventOutbox(storage.sql as never);
    const event = { event_type: "llm_tokens", schema_version: 2, unit: "tokens", idempotency_key: "run:evicted", quantity: 9 };
    enqueueUsageEvent(storage.sql as never, "tenant-a", event, 1_000);
    initUsageEventOutbox(storage.sql as never); // same durable SQLite, newly constructed DO/schema owner
    let calls = 0;
    for (const now of [1_000, 11_000, 31_000]) {
      const result = await flushUsageEventOutbox(storage.sql as never, async () => { calls++; throw new Error("billing_unavailable"); }, now);
      expect(result.failed).toBe(1);
    }
    const delivered = await flushUsageEventOutbox(storage.sql as never, async (payload, tenantId) => {
      calls++;
      expect(payload).toEqual(event);
      expect(tenantId).toBe("tenant-a");
    }, 71_000);
    expect(delivered).toMatchObject({ delivered: 1, failed: 0, nextAttemptAt: null });
    expect(calls).toBe(4);
    expect(storage.sql.exec("SELECT status,attempts FROM billing_usage_event_outbox").toArray()).toEqual([{ status: "delivered", attempts: 4 }]);
  });

  it("flushes a persisted event from a reconstructed Agent DO on its next alarm", async () => {
    const base = createDOStorage();
    const storage = Object.assign(base, { async list() { return new Map(); } });
    const first = new NaelaoAgentDO({ storage, id: { toString: () => "agent-outbox" } } as never,
      { PLATFORM_SECRET: "outbox-secret" } as never);
    (first as unknown as { ensureInit(): void }).ensureInit();
    const event = { event_type: "llm_tokens", schema_version: 2, unit: "tokens", idempotency_key: "run:eviction", quantity: 12 };
    enqueueUsageEvent(storage.sql as never, "tenant-a", event, 1_000);

    const deliveries: Array<{ tenant: string; event: Record<string, unknown> }> = [];
    const second = new NaelaoAgentDO({ storage, id: { toString: () => "agent-outbox" } } as never,
      { PLATFORM_SECRET: "outbox-secret", BILLING_WORKER: { async fetch(request: Request) {
        deliveries.push({ tenant: request.headers.get("x-naelao-tenant-id") ?? "", event: await request.json() as Record<string, unknown> });
        return new Response(null, { status: deliveries.length < 4 ? 503 : 201 });
      } } } as never);
    const clock = vi.spyOn(Date, "now");
    try {
      for (const now of [1_000, 11_000, 31_000, 71_000]) {
        clock.mockReturnValue(now);
        await second.alarm();
      }
    } finally { clock.mockRestore(); }
    expect(deliveries).toEqual(Array.from({ length: 4 }, () => ({ tenant: "tenant-a", event })));
    expect(storage.sql.exec("SELECT status,attempts FROM billing_usage_event_outbox").toArray()).toEqual([{ status: "delivered", attempts: 4 }]);
  });

  it("rejects missing idempotency keys and oversized payloads before enqueue", () => {
    const storage = createDOStorage();
    initUsageEventOutbox(storage.sql as never);
    expect(() => enqueueUsageEvent(storage.sql as never, "tenant-a", { event_type: "x" })).toThrow("idempotency_key_required");
    expect(() => enqueueUsageEvent(storage.sql as never, "tenant-a", { idempotency_key: "key", data: "x".repeat(70_000) })).toThrow("payload_too_large");
  });
});
