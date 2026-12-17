import { describe, it, expect } from "vitest";
import {
  RESUME_POLL_INTERVAL_MS,
  nextResumeStep,
  parseRunStreamFrame,
  planDoneFrame,
  planMountedRun,
  shouldOpenRunStream,
} from "./chat-run-stream";

// D22.W8: the SSE/poll decision logic lifted out of Chat.tsx streamRun, attachToRun and watchForResume.

const isUserStopped = (text: string | undefined) => !!text && text.startsWith("Stopped by you");

describe("parseRunStreamFrame", () => {
  it("parses a JSON frame and ignores malformed chunks", () => {
    expect(parseRunStreamFrame('{"type":"delta","content":"hi"}')).toEqual({ type: "delta", content: "hi" });
    expect(parseRunStreamFrame("{not json")).toBeNull();
  });
});

describe("shouldOpenRunStream", () => {
  it("opens a stream once per run id, however many paths ask", () => {
    expect(shouldOpenRunStream(null, "run-1")).toBe(true);
    expect(shouldOpenRunStream("run-1", "run-1")).toBe(false);
    expect(shouldOpenRunStream("run-1", "run-2")).toBe(true);
  });
});

describe("planDoneFrame", () => {
  it("finalises a completed run with its final answer and records the run", () => {
    const plan = planDoneFrame({ data: { type: "done", status: "completed", run_id: "r1", final_answer: "Done." }, runId: "fallback", accumulated: "Do", isUserStopped });
    expect(plan.lastRun).toEqual({ id: "r1", status: "completed", final_answer: "Done." });
    expect(plan.finalize).toBe(true);
    expect(plan.answerText).toBe("Done.");
    expect(plan.failure).toBeNull();
    expect(plan.handleLiveFailure).toBe(false);
  });

  it("uses the streamed text and the caller's run id when the frame carries neither", () => {
    const plan = planDoneFrame({ data: { type: "done" }, runId: "fallback", accumulated: "partial", isUserStopped });
    expect(plan.lastRun).toEqual({ id: "fallback", status: "completed", final_answer: "partial" });
    expect(plan.finalize).toBe(true);
  });

  it("finalises a run waiting on an approval", () => {
    const plan = planDoneFrame({ data: { type: "done", status: "awaiting_approval", final_answer: "Need OK" }, runId: "r", accumulated: "", isUserStopped });
    expect(plan.finalize).toBe(true);
  });

  it("does not finalise an empty answer", () => {
    const plan = planDoneFrame({ data: { type: "done", status: "completed" }, runId: "r", accumulated: "", isUserStopped });
    expect(plan.finalize).toBe(false);
    expect(plan.failure).toBeNull();
  });

  it("reports a billing failure with the billing code and the server message", () => {
    const plan = planDoneFrame({
      data: { type: "done", status: "failed", error: "Out of credits", error_code: "insufficient_credits" },
      runId: "r", accumulated: "", isUserStopped,
    });
    expect(plan.finalize).toBe(false);
    expect(plan.failure).toEqual({ kind: "billing", code: "insufficient_credits", message: "Out of credits" });
    expect(plan.handleLiveFailure).toBe(true);
  });

  it("reports a generic failure with a user-facing message", () => {
    const plan = planDoneFrame({ data: { type: "done", status: "failed", error: "boom" }, runId: "r", accumulated: "", isUserStopped });
    expect(plan.failure).toMatchObject({ kind: "error" });
    expect(plan.failure?.kind === "error" ? plan.failure.message : "").toEqual(expect.any(String));
    expect(plan.handleLiveFailure).toBe(true);
  });

  it("stays silent about a run the person stopped", () => {
    const plan = planDoneFrame({ data: { type: "done", status: "cancelled", error: "Stopped by you" }, runId: "r", accumulated: "", isUserStopped });
    expect(plan.failure).toBeNull();
    expect(plan.handleLiveFailure).toBe(true);
  });

  it("keeps a still-open approval visible beside a failure", () => {
    const deferred = [{ call_id: "c1" }] as never;
    const plan = planDoneFrame({ data: { type: "done", status: "failed", error: "x", deferred_approvals: deferred }, runId: "r", accumulated: "", isUserStopped });
    expect(plan.deferredApprovals).toBe(deferred);
  });
});

describe("nextResumeStep", () => {
  const deadline = 20_000;

  it("attaches as soon as the continuation run id appears", () => {
    expect(nextResumeStep({ resumedRunId: "run-9", now: 1_000, deadline })).toEqual({ action: "attach", runId: "run-9" });
  });

  it("keeps polling at the fixed interval until the deadline", () => {
    expect(nextResumeStep({ resumedRunId: null, now: 1_000, deadline })).toEqual({ action: "retry", delayMs: RESUME_POLL_INTERVAL_MS });
    expect(RESUME_POLL_INTERVAL_MS).toBe(1500);
  });

  it("stops at the deadline without attaching", () => {
    expect(nextResumeStep({ resumedRunId: null, now: deadline, deadline })).toEqual({ action: "stop" });
  });
});

describe("planMountedRun", () => {
  it("attaches to a run still running and settles any other status", () => {
    expect(planMountedRun({ status: "running" } as never)).toEqual({ action: "attach" });
    expect(planMountedRun({ status: "completed" } as never)).toEqual({ action: "settle" });
  });
});
