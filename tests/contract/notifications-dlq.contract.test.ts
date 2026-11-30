import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { queue } from "../../workers/notifications/src/index.js";

afterEach(() => vi.unstubAllGlobals());

function harness() {
  const writes: Array<{ sql: string; args: unknown[] }> = [];
  const db = {
    prepare(sql: string) {
      return { bind(...args: unknown[]) {
        return {
          async first() { return sql.includes("SELECT status FROM orgs") ? { status: "active" } : null; },
          async run() { writes.push({ sql, args }); return { meta: { changes: 1 } }; },
        };
      } };
    },
  };
  return { writes, db };
}

describe("notifications DLQ queue contract", () => {
  const config = readFileSync(fileURLToPath(new URL("../../workers/notifications/wrangler.toml", import.meta.url)), "utf8");
  const dlqQueues = ["naelao-notifications-dlq", "naelao-notifications-dlq-staging", "naelao-notifications-dlq-production"];

  it("declares one dead-letter consumer for each deployment environment", () => {
    const configured = [...config.matchAll(/^queue\s*=\s*"([^"]*-dlq(?:-[^"]+)?)"$/gm)].map((match) => match[1]);
    expect(configured).toEqual(dlqQueues);
  });

  it.each(dlqQueues)("%s records terminal status without replaying or retaining message content", async (queueName) => {
    const { writes, db } = harness();
    const outbound = vi.fn(async () => new Response("should not send"));
    vi.stubGlobal("fetch", outbound);
    const message = {
      id: "provider-message-1", attempts: 4,
      body: {
        type: "email", tenantId: "org-1", email: "private@example.test",
        notificationId: "account-alert:provider-message-1", subject: "Sensitive subject",
        html: "Sensitive message body", data: { credential: "do-not-persist" },
      },
      ack: vi.fn(), retry: vi.fn(),
    };

    await queue({ queue: queueName, messages: [message] } as never, { PLATFORM_DB: db } as never);

    const outcome = writes.find((write) => write.sql.includes("INSERT INTO notification_delivery_attempts"));
    expect(outcome?.args).toContain("dead_lettered");
    expect(outcome?.args).toContain("queue_dead_lettered");
    expect(outcome?.args).toContain("account-alert:provider-message-1");
    expect(outcome?.args).not.toContain("private@example.test");
    expect(outcome?.args).not.toContain("Sensitive subject");
    expect(outcome?.args).not.toContain("Sensitive message body");
    expect(outcome?.args).not.toContain("do-not-persist");
    expect(message.ack).toHaveBeenCalledOnce();
    expect(message.retry).not.toHaveBeenCalled();
    expect(outbound).not.toHaveBeenCalled();
  });

  it("does not treat the primary notification queue as a dead-letter queue", async () => {
    const { writes, db } = harness();
    const message = {
      id: "poison-1", attempts: 1,
      body: { type: "future_notification", tenantId: "org-1", notificationId: "future:poison-1" },
      ack: vi.fn(), retry: vi.fn(),
    };
    await queue({ queue: "naelao-notifications-queue-staging", messages: [message] } as never, { PLATFORM_DB: db } as never);
    expect(message.retry).toHaveBeenCalledOnce();
    expect(message.ack).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });
});
