import { describe, expect, it } from "vitest";
import { enqueueUsageEvent } from "./usage-event-outbox.js";

describe("a usage record for an installed handler", () => {
  const rows: unknown[][] = [];
  const sql = { exec: (_query: string, ...args: unknown[]) => { rows.push(args); return { toArray: () => [] }; } } as never;
  const key = (id: string) => `channel-answer:installation:${"t".repeat(36)}:ext_customer_service_website:space:${"s".repeat(36)}:project:${"p".repeat(36)}:bound:${"m".repeat(36)}-${id}`;

  it("is kept when its key is longer than billing accepts, and stays unique per message", () => {
    expect(key("m1").length).toBeGreaterThan(200);
    const first = enqueueUsageEvent(sql, "tenant", { idempotency_key: key("m1") });
    const second = enqueueUsageEvent(sql, "tenant", { idempotency_key: key("m2") });
    expect(first.length).toBeLessThanOrEqual(200);
    expect(first).not.toBe(second);
    expect(enqueueUsageEvent(sql, "tenant", { idempotency_key: key("m1") })).toBe(first);
    expect(JSON.parse(rows[0]![2] as string).idempotency_key).toBe(first);
  });
});
