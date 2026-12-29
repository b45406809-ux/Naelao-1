import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { handleChannelSessionQueue } from "./session-queue.js";

// D12.M1.2: a customer's message gets 10 retries; other work on the same queue is not run more often than before.
describe("channel queue retries", () => {
  const ingress = { type: "channel_ingress", channel: "slack", spaceId: "platform", stored: { headers: {}, rawBody: "{}" } };
  const other = { type: "provider_event_reference", tenantId: "t", spaceId: "s", agentId: "a", connectionId: "c", accountId: "x", subscriptionId: "u", eventId: "e", deliveryId: "d", serviceId: "v", eventType: "y", threadRef: "r", dataRef: "f" };
  const run = async (body: object, attempts: number) => {
    const process = vi.fn(async () => { throw new Error("down"); });
    const retry = vi.fn();
    await handleChannelSessionQueue([{ id: "1", body, attempts, ack: vi.fn(), retry }] as never, { process, logError: vi.fn() } as never);
    return { processed: process.mock.calls.length, retried: retry.mock.calls };
  };

  it("keeps working a customer message up to the queue's limit", async () => {
    expect(await run(ingress, 9)).toEqual({ processed: 1, retried: [[{ delaySeconds: 480 }]] });
  });
  it("stops working other messages after four attempts and still dead-letters them", async () => {
    expect((await run(other, 4)).processed).toBe(1);
    expect(await run(other, 5)).toEqual({ processed: 0, retried: [[]] });
  });
  it("is set to 10 retries in every environment", () => {
    const config = readFileSync(fileURLToPath(new URL("../../wrangler.toml", import.meta.url)), "utf8");
    const blocks = config.split(/^(?=\[)/m).filter((block) => /queues\.consumers\]\]/.test(block) && /^queue = "naelao-channel-sessions(-staging|-production)?"$/m.test(block));
    expect(blocks).toHaveLength(3);
    for (const block of blocks) expect(block).toMatch(/^max_retries = 10$/m);
  });
});
