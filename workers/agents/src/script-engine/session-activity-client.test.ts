import { describe, expect, it, vi } from "vitest";
import { boardBody, boardKindForTrigger, noticeSignature, readSessionBoard, writeSessionActivity, type BoardWriteOptions, BOARD_HEARTBEAT_MS, createBoardRun } from "./session-activity-client.js";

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
    expect(new URL(request.url).search).toBe("?viewer_id=alice&role_rank=0");
    expect(await readSessionBoard(opts({ spacesWorker: { fetch: async () => new Response("no", { status: 500 }) } as unknown as Fetcher }))).toBeNull();
    expect(await readSessionBoard(opts({ userId: undefined }))).toBeNull();
  });
  it("ignores the changing age when deciding whether the notice changed", () => {
    expect(noticeSignature("- a is running (2 min ago; files: x)")).toBe(noticeSignature("- a is running (7 min ago; files: x)"));
    expect(noticeSignature("- a is running (2 min ago)")).not.toBe(noticeSignature("- a is parked (2 min ago)"));
  });
});

describe("createBoardRun (per-step board writes)", () => {
  const opts = { sessionId: "s1", userId: "u", goal: "g" } as never;
  const edit = (file: string, ok: boolean | null = true) => ({ phase: "run", name: "Edit", detail: "Edit", params: { file_path: file }, ...(ok === null ? {} : { ok }) }) as never;
  const recorder = () => {
    const writes: Array<{ state: string; paths: number }> = [];
    let clock = 1_000_000;
    const run = createBoardRun(opts, { now: () => clock, write: async (_o, state) => {
      await Promise.resolve();
      writes.push({ state: state.state, paths: (state.trace ?? []).filter(s => s.name === "Edit").length });
      return true;
    } });
    return { run, writes, tick: (ms: number) => { clock += ms; } };
  };

  it("writes on a newly touched file, not on in-flight or unchanged steps, and heartbeats a long run", async () => {
    const { run, writes, tick } = recorder();
    await run.start();
    expect(run.step(edit("a.ts", null))).toBeUndefined();
    await run.step(edit("a.ts"));
    expect(run.step(edit("a.ts"))).toBeUndefined();
    tick(BOARD_HEARTBEAT_MS);
    await run.step({ phase: "reason", detail: "x", ok: true } as never);
    await run.step(edit("b.ts"));
    expect(writes.map(w => w.state)).toEqual(["running", "running", "running", "running"]);
    expect(writes[1]!.paths).toBe(1);
  });

  it("keeps the final write last and ignores steps that arrive after it", async () => {
    const { run, writes } = recorder();
    void run.start();
    void run.step(edit("a.ts"));
    const last = run.finish({ state: "finished" });
    expect(run.step(edit("late.ts"))).toBeUndefined();
    await last;
    expect(writes.map(w => w.state)).toEqual(["running", "running", "finished"]);
    expect(writes[2]!.paths).toBe(1);
  });

  it("keeps writing after one write fails", async () => {
    let calls = 0;
    const run = createBoardRun(opts, { write: async () => { calls += 1; if (calls === 1) throw new Error("down"); return true; } });
    await run.start();
    await run.finish({ state: "finished" });
    expect(calls).toBe(2);
  });
});
