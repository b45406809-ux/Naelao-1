import { describe, expect, it } from "vitest";
import { NaelaoAgentDO } from "../../workers/agents/src/do/NaelaoAgentDO.js";
import { createDOStorage } from "./helpers/sqlite-do-shim.js";

// D18.M2.2: the chat message for a waiting decision carries its kind and reader, so quiet hours apply;
// when it is held, no email goes out in its place.

function setup(reply: Record<string, unknown>, status: number) {
  const sends: Array<Record<string, unknown>> = [];
  const spaces = { fetch: async (request: Request) => {
    const url = new URL(request.url);
    if (url.pathname.endsWith("/executive/contacts")) return Response.json({ data: [{ user_id: "u1", channel: "telegram", contact_id: "c1" }] });
    if (url.pathname.endsWith("/owner-contact")) return Response.json({ found: true, email: "owner@example.com" });
    if (url.pathname.endsWith("/presence")) return Response.json({ count: 0 });
    return Response.json({});
  } };
  const notifications = { fetch: async (request: Request) => { sends.push(await request.json()); return Response.json(reply, { status }); } };
  const agent = new NaelaoAgentDO({ storage: createDOStorage(), waitUntil: () => {} } as never,
    { PLATFORM_SECRET: "test-secret", SPACES_WORKER: spaces, NOTIFICATIONS_WORKER: notifications } as never);
  const notify = (agent as unknown as { notifyApprovalRequested(...args: string[]): Promise<void> }).notifyApprovalRequested.bind(agent);
  return { sends, run: () => notify("space-1", "tenant-1", "naelao-agent", "a1", "AskUser", "Which day?") };
}

describe("approval messages and quiet hours", () => {
  it("names the kind and the reader, and stops at a held message", async () => {
    const { sends, run } = setup({ delivered: false, outcome: "not_sent", reason: "quiet_hours", deferred: true }, 409);
    await run();
    expect(sends.map((send) => [send["channel"], send["kind"], send["user_id"]])).toEqual([["telegram", "approval_requested", "u1"]]);
  });

  it("still falls back to email when the chat message failed for another reason", async () => {
    const { sends, run } = setup({ delivered: false, outcome: "not_sent", reason: "channel_not_connected" }, 409);
    await run();
    expect(sends.map((send) => send["channel"])).toEqual(["telegram", "email"]);
  });
});
