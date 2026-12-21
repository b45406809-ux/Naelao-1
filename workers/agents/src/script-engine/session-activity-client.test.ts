import { describe, expect, it, vi } from "vitest";
import { boardBody, boardKindForTrigger, writeSessionActivity, type BoardWriteOptions } from "./session-activity-client.js";

const opts = (over: Partial<BoardWriteOptions> = {}): BoardWriteOptions => ({
  spacesWorker: { fetch: vi.fn(async () => Response.json({ revision: 1, changed: true })) } as unknown as Fetcher,
  platformSecret: "s", mintInternalToken: async () => "tok", spaceId: "space", tenantId: "tenant", boardKey: "proj", sessionId: "sess",
  userId: "alice", trigger: "chat", goal: "Fix the title", ...over,
});

describe("D07.P15.d.1 agent-side board writes", () => {
  it("maps what woke the run to a row kind", () => {
    expect(boardKindForTrigger(undefined)).toBe("chat");
    expect(boardKindForTrigger("parked_continuation")).toBe("chat");
    expect(boardKindForTrigger("scheduled_job")).toBe("schedule");
    expect(boardKindForTrigger("blackboard_wake")).toBe("heartbeat");
  });
  it("keeps a person's chat private and owned, and a heartbeat project-visible and ownerless", () => {
    expect(boardBody(opts(), { state: "running" })).toMatchObject({ kind: "chat", owner_user_id: "alice", visibility: "private", state: "running" });
    expect(boardBody(opts({ trigger: "scheduled_job", userId: "alice" }), { state: "finished" }))
      .toMatchObject({ kind: "schedule", owner_user_id: null, visibility: "project" });
    expect(boardBody(opts({ userId: undefined }), { state: "running" })).toBeNull();
  });
  it("lists edited paths from the trace, never content", () => {
    const body = boardBody(opts(), { state: "finished", trace: [{ seq: 1, phase: "run", name: "Edit", ok: true, params: { file_path: "a.md", new_string: "SECRET BODY" } }] });
    expect(body).toMatchObject({ touched_paths: ["a.md"] });
    expect(JSON.stringify(body)).not.toContain("SECRET BODY");
  });
  it("PUTs through the internal route with the tenant token, and never throws", async () => {
    const o = opts();
    expect(await writeSessionActivity(o, { state: "parked", pendingItems: 2 })).toBe(true);
    const request = (o.spacesWorker.fetch as ReturnType<typeof vi.fn>).mock.calls[0]![0] as Request;
    expect(request.method).toBe("PUT");
    expect(new URL(request.url).pathname).toBe("/spaces/space/projects/proj/session-activity");
    expect(request.headers.get("x-naelao-internal-token")).toBe("tok");
    expect(await request.json()).toMatchObject({ state: "parked", pending_items: 2 });
    const broken = opts({ spacesWorker: { fetch: async () => { throw new Error("down"); } } as unknown as Fetcher });
    expect(await writeSessionActivity(broken, { state: "running" })).toBe(false);
  });
});
