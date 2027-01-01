import { describe, expect, it, vi } from "vitest";
import { queue } from "./queue-consumer.js";

// D21-08: the dead-letter queue is drained here because the admin worker is not deployed.
function batch(name: string, body: unknown) {
  const message = { id: "m1", body, ack: vi.fn(), retry: vi.fn() };
  return { message, batch: { queue: name, messages: [message] } as never };
}

function db(fail = false) {
  const rows: unknown[][] = [];
  return { rows, env: { PLATFORM_DB: { prepare: (sql: string) => ({ bind: (...values: unknown[]) => ({
    run: async () => { if (fail) throw new Error("d1 down"); rows.push([sql, ...values]); },
  }) }) } } as never };
}

describe("dead letters", () => {
  it("are stored for review and acknowledged", async () => {
    const { rows, env } = db();
    const { message, batch: letters } = batch("naelao-dlq-staging", { type: "space.provision", space_id: "s1" });
    await queue(letters, env);
    expect(rows).toHaveLength(1);
    expect(String(rows[0]![0])).toContain("INSERT OR IGNORE INTO platform_failures");
    expect(rows[0]!.slice(1, 3)).toEqual(["dlq:m1", "space.provision"]);
    expect(message.ack).toHaveBeenCalled();
    expect(message.retry).not.toHaveBeenCalled();
  });

  it("are retried when they cannot be stored", async () => {
    const { env } = db(true);
    const { message, batch: letters } = batch("naelao-dlq-staging", null);
    await queue(letters, env);
    expect(message.retry).toHaveBeenCalled();
    expect(message.ack).not.toHaveBeenCalled();
  });
});
