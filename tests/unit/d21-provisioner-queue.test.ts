import { describe, expect, it, vi } from "vitest";

// D21-06 (spec D21.M2.3): the provisioning queue consumer runs at most 4 messages at once, and one poison
// message does not stop the batch. Red until workers/provisioner/src/index.ts `queue()` runs the batch with
// bounded parallelism (proposed 4). The handler is mocked so only the consumer's scheduling is under test.

const handled: string[] = [];
const inFlight = { now: 0, max: 0 };

vi.mock("../../workers/provisioner/src/queue-message-handler", () => ({
  // Like the real handler, a failure is caught and turned into message.retry(); it never escapes.
  handleProvisionQueueMessage: vi.fn(async (message: { body: { id: string; poison?: boolean }; retry: () => void; ack: () => void }) => {
    inFlight.now += 1;
    inFlight.max = Math.max(inFlight.max, inFlight.now);
    await new Promise((resolve) => setTimeout(resolve, 5));
    inFlight.now -= 1;
    handled.push(message.body.id);
    if (message.body.poison) { message.retry(); return; }
    message.ack();
  }),
}));

const { queue } = await import("../../workers/provisioner/src/index");

function batch(count: number, poisonIndex = -1) {
  const messages = Array.from({ length: count }, (_, i) => ({
    body: { id: `m${i}`, type: "space_provision", poison: i === poisonIndex },
    ack: vi.fn(),
    retry: vi.fn(),
  }));
  return { messages } as unknown as MessageBatch<never>;
}

describe("D21-06 provisioner queue consumer", () => {
  it("processes at most 4 messages concurrently", async () => {
    handled.length = 0;
    inFlight.now = 0;
    inFlight.max = 0;
    await queue(batch(12), {} as never);
    expect(handled.length).toBe(12);
    expect(inFlight.max).toBeLessThanOrEqual(4);
    expect(inFlight.max).toBeGreaterThan(1);
  });

  it("does not let one poison message stop the rest of the batch", async () => {
    handled.length = 0;
    inFlight.now = 0;
    inFlight.max = 0;
    await queue(batch(6, 2), {} as never);
    expect(handled.sort()).toEqual(["m0", "m1", "m2", "m3", "m4", "m5"]);
  });
});
