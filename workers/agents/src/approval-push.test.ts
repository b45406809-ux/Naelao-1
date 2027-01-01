import { describe, expect, it, vi } from "vitest";
import { pushApproval } from "./approval-push.js";

const input = { tenantId: "t", spaceId: "sp", approvalId: "ap1", title: "Approval needed", body: "Send the invoice" };
const env = (fetch: (request: Request) => Promise<Response>, ids: string[] = ["owner", "admin"]) => ({
  PLATFORM_DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: ids.map((user_id) => ({ user_id })) }) }) }) } as never,
  NOTIFICATIONS_WORKER: { fetch } as never, PLATFORM_SECRET: "s",
});

describe("browser push for approvals (D22.W12, 11.G6)", () => {
  it("pushes the owner and admins with one id each", async () => {
    const fetch = vi.fn(async (_request: Request) => new Response("{}"));
    await pushApproval(env(fetch), input);
    const sent = await Promise.all(fetch.mock.calls.map(([request]) => request.json() as Promise<Record<string, string>>));
    expect(sent.map((s) => s.notification_id)).toEqual(["approval:ap1:owner:web_push", "approval:ap1:admin:web_push"]);
    expect(sent[0]).toMatchObject({ channel: "web_push", user_id: "owner", space_id: "sp", alert_kind: "decision", subject: "Approval needed", message: "Send the invoice" });
  });

  it("pushes only the named recipient for a guest action", async () => {
    const fetch = vi.fn(async (_request: Request) => new Response("{}"));
    await pushApproval(env(fetch), { ...input, recipientUserId: "bot-owner" });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((await fetch.mock.calls[0]![0].json() as { user_id: string }).user_id).toBe("bot-owner");
  });

  it("carries on after a failed send and never throws", async () => {
    const fetch = vi.fn(async (_request: Request): Promise<Response> => { throw new Error("down"); });
    await expect(pushApproval(env(fetch), input)).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(2);
    await expect(pushApproval({ ...env(fetch), NOTIFICATIONS_WORKER: undefined }, input)).resolves.toBeUndefined();
  });
});
