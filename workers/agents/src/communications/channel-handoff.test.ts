import { describe, expect, it, vi } from "vitest";
import { handoffGoal, runChannelHandoff } from "./channel-handoff.js";

const input = { channel: "telegram", message: "The report is ready.", sourceSessionId: "s-1" };
function ports(run: () => Promise<{ output: string; status: number }>, sends = true) {
  return { run: vi.fn(run), send: vi.fn(async () => sends), record: vi.fn(async () => {}), finish: vi.fn(async () => {}) };
}

describe("hand-off to the channel chat", () => {
  it("tells the chat what to say and where to read more, and sends what the chat writes", async () => {
    const p = ports(async () => ({ output: "Your report is ready to read.", status: 200 }));
    await runChannelHandoff(p, input);
    expect(p.run).toHaveBeenCalledWith(handoffGoal(input));
    expect(handoffGoal(input)).toContain('conversation.read {"session_id":"s-1"}');
    expect(p.send).toHaveBeenCalledWith("Your report is ready to read.");
    expect(p.record).not.toHaveBeenCalled();
    expect(p.finish).toHaveBeenCalledWith("delivered");
  });

  it.each([
    ["the plan limit is reached", async () => ({ output: "", status: 402 })],
    ["the run throws", async () => { throw new Error("down"); }],
  ])("sends and records the original words when %s", async (_label, run) => {
    const p = ports(run);
    await runChannelHandoff(p, input);
    expect(p.send).toHaveBeenCalledWith(input.message);
    expect(p.record).toHaveBeenCalledWith(input.message);
    expect(p.finish).toHaveBeenCalledWith("delivered");
  });

  it("holds, and does not repeat, a send that is not confirmed", async () => {
    const p = ports(async () => ({ output: "ok then", status: 200 }), false);
    await runChannelHandoff(p, input);
    expect(p.send).toHaveBeenCalledTimes(1);
    expect(p.finish).toHaveBeenCalledWith("held");
  });
});
