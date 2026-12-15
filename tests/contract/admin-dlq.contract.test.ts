import { describe, expect, it, vi } from "vitest";
import { queue } from "../../workers/admin/src/index.js";

describe("naelao-dlq consumer contract", () => {
  it("persists the original dead-letter body under a stable idempotency key, then acknowledges", async () => {
    const run = vi.fn(async () => undefined);
    const bound: unknown[][] = [];
    const bind = vi.fn((...values: unknown[]) => {
      bound.push(values);
      return { run };
    });
    const prepare = vi.fn(() => ({ bind }));
    const ack = vi.fn();
    const retry = vi.fn();
    const body = {
      type: "kb.ingest",
      docId: "doc-7",
      spaceId: "space-2",
      tenantId: "tenant-3",
      reason: "retry limit exhausted",
    };

    await queue({ messages: [{ id: "dead-letter-42", body, ack, retry }] } as never, {
      PLATFORM_DB: { prepare },
    } as never);

    expect(prepare).toHaveBeenCalledOnce();
    expect(prepare.mock.calls[0]?.[0]).toContain("INSERT OR IGNORE INTO platform_failures");
    expect(bound).toHaveLength(1);
    expect(bound[0]).toEqual([
      "dlq:dead-letter-42",
      "kb.ingest",
      JSON.stringify(body),
      "DLQ: exhausted retries for message type=kb.ingest",
      expect.any(String),
    ]);
    expect((bound[0]?.[4] as string)).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(ack).toHaveBeenCalledOnce();
    expect(retry).not.toHaveBeenCalled();
  });

  it("retries the dead-letter message when the failure record cannot be stored", async () => {
    const ack = vi.fn();
    const retry = vi.fn();
    const run = vi.fn(async () => { throw new Error("D1 unavailable"); });
    const prepare = vi.fn(() => ({ bind: vi.fn(() => ({ run })) }));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    await queue({ messages: [{ id: "dead-letter-43", body: { message_type: "provisioning" }, ack, retry }] } as never, {
      PLATFORM_DB: { prepare },
    } as never);

    error.mockRestore();
    expect(ack).not.toHaveBeenCalled();
    expect(retry).toHaveBeenCalledOnce();
  });

  it("keeps message payload values out of application logs", async () => {
    const run = vi.fn(async () => undefined);
    const prepare = vi.fn(() => ({ bind: vi.fn(() => ({ run })) }));
    const ack = vi.fn();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      await queue({
        messages: [{
          id: "dead-letter-private",
          body: { type: "webhook.failed", email: "private@example.test", token: "do-not-log" },
          ack,
          retry: vi.fn(),
        }],
      } as never, { PLATFORM_DB: { prepare } } as never);

      const logged = error.mock.calls.flat().join(" ");
      expect(logged).toContain("dead-letter-private");
      expect(logged).toContain("webhook.failed");
      expect(logged).not.toContain("private@example.test");
      expect(logged).not.toContain("do-not-log");
      expect(ack).toHaveBeenCalledOnce();
    } finally {
      error.mockRestore();
    }
  });
});
