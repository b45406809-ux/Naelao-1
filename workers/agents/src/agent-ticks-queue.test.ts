import { describe, expect, it, vi } from "vitest";
import { handleAgentTicksQueue } from "./index";

function message(body: unknown) {
  return { id: "m", body, ack: vi.fn(), retry: vi.fn() };
}

// D20.8.7 (T0-19): what the agent tick consumer does with each kind of message.
describe("agent tick queue contract", () => {
  const env = { PLATFORM_DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) } };

  it.each([
    ["an unknown kind", { kind: "mystery", spaceId: "s", tenantId: "t" }],
    ["no tenant", { kind: "heartbeat", spaceId: "s" }],
    ["no space", { kind: "scheduled_job", tenantId: "t", jobId: "j" }],
    ["not an object", "tick"],
  ])("sends %s towards the dead-letter queue", async (_name, body) => {
    const entry = message(body);
    await handleAgentTicksQueue({ messages: [entry] } as never, env as never);
    expect(entry.retry).toHaveBeenCalledOnce();
    expect(entry.ack).not.toHaveBeenCalled();
  });

  it("acks a tick for a space that is no longer active without acting", async () => {
    const entry = message({ kind: "heartbeat", spaceId: "s", tenantId: "t" });
    await handleAgentTicksQueue({ messages: [entry] } as never, env as never);
    expect(entry.ack).toHaveBeenCalledOnce();
    expect(entry.retry).not.toHaveBeenCalled();
  });

  it("retries when the authorization check fails", async () => {
    const entry = message({ kind: "heartbeat", spaceId: "s", tenantId: "t" });
    await handleAgentTicksQueue({ messages: [entry] } as never, { PLATFORM_DB: { prepare: () => { throw new Error("d1 down"); } } } as never);
    expect(entry.retry).toHaveBeenCalledOnce();
    expect(entry.ack).not.toHaveBeenCalled();
  });
});
