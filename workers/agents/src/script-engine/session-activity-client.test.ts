import { describe, expect, it, vi } from "vitest";
import { boardBody, boardKindForTrigger, noticeSignature, readSessionBoard, writeSessionActivity, type BoardWriteOptions } from "./session-activity-client.js";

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

  it("reads the board for the person the run answers, and returns null when it cannot", async () => {
    const rows = [{ session_id: "x", kind: "heartbeat", state: "running", touched_paths: [], pending_items: 0, updated_at: 1, private: false, own: false }];
    const o = opts({ spacesWorker: { fetch: vi.fn(async () => Response.json({ revision: 3, rows })) } as unknown as Fetcher });
    expect(await readSessionBoard(o)).toEqual(rows);
    const request = (o.spacesWorker.fetch as ReturnType<typeof vi.fn>).mock.calls[0]![0] as Request;
    expect(request.method).toBe("GET");
    expect(new URL(request.url).search).toBe("?viewer_id=alice");
    expect(await readSessionBoard(opts({ spacesWorker: { fetch: async () => new Response("no", { status: 500 }) } as unknown as Fetcher }))).toBeNull();
    expect(await readSessionBoard(opts({ userId: undefined }))).toBeNull();
  });
  it("ignores the changing age when deciding whether the notice changed", () => {
    expect(noticeSignature("- a is running (2 min ago; files: x)")).toBe(noticeSignature("- a is running (7 min ago; files: x)"));
    expect(noticeSignature("- a is running (2 min ago)")).not.toBe(noticeSignature("- a is parked (2 min ago)"));
  });
});
