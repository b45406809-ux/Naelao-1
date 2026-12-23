import { describe, expect, it, vi } from "vitest";
import { NaelaoAgentDO } from "./do/NaelaoAgentDO.js";

// D03.M2.3: a paused bot tells a customer it is away, once per conversation per pause.
describe("paused bot away message", () => {
  const msg = { session_id: "c1", channel: "whatsapp", channel_user_id: "+15550001111", channel_extension_instance_id: "i1", provider_connection_id: "p1" };

  function setup() {
    const kv = new Map<string, string>();
    const agent = Object.create(NaelaoAgentDO.prototype) as Record<string, unknown>;
    agent.ctx = { storage: { get: async (key: string) => kv.get(key), put: async (key: string, value: string) => void kv.set(key, value) } };
    const run = vi.fn(async () => ({ ok: true }));
    const send = (message: Record<string, unknown>, config: Record<string, unknown>) =>
      (agent.sendAwayMessage as (...args: unknown[]) => Promise<void>).call(agent, { run }, message, config);
    return { run, send };
  }

  it("sends the owner's text once, and again only for a later pause", async () => {
    const { run, send } = setup();
    const first = { away_message: "Back on Monday.", bot_paused_at: "2026-12-23T10:00:00Z" };
    await send(msg, first);
    await send(msg, first);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith("notify.whatsapp", expect.objectContaining({ to: "+15550001111", message: "Back on Monday.", installation_id: "i1" }));
    await send(msg, { ...first, bot_paused_at: "2026-12-24T10:00:00Z" });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("sends nothing without a message, a channel handler, or in an owner's test chat", async () => {
    const { run, send } = setup();
    await send(msg, { away_message: "  " });
    await send({ ...msg, channel_extension_instance_id: null }, { away_message: "Away" });
    await send({ ...msg, customer_test_session_id: "t1" }, { away_message: "Away" });
    expect(run).not.toHaveBeenCalled();
  });
});
