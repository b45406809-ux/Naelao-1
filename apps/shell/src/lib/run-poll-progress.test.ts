import { describe, expect, it } from "vitest";
import { BILLING_ERROR_CODES, RUNNING_WATCH_CAP_MS, STALL_TIMEOUT_MS, nextPollDeadline, progressSignature } from "./run-poll-progress";

const step = (seq: number, extra: Record<string, unknown> = {}) => ({ seq, phase: "tool", name: "search", ...extra });

describe("run poll progress policy (D22.W8 transport split)", () => {
  it("changes the signature when a step is added, the reply grows or the last step changes", () => {
    const base = progressSignature({ status: "running", live_steps: [step(1)], partial_answer: "Hi" } as never);
    expect(progressSignature({ status: "running", live_steps: [step(1), step(2)], partial_answer: "Hi" } as never)).not.toBe(base);
    expect(progressSignature({ status: "running", live_steps: [step(1)], partial_answer: "Hi there" } as never)).not.toBe(base);
    expect(progressSignature({ status: "running", live_steps: [step(1, { ok: false })], partial_answer: "Hi" } as never)).not.toBe(base);
  });

  it("uses the final answer length when there is no partial answer", () => {
    expect(progressSignature({ status: "completed", final_answer: "done" } as never)).toBe("0::4");
  });

  it("resets the stall deadline to a full window when progress is seen", () => {
    const next = nextPollDeadline({ now: 1_000, watchStartedAt: 0, currentDeadline: 500, previousSignature: "", run: { status: "running", partial_answer: "x" } as never });
    expect(next.deadline).toBe(1_000 + STALL_TIMEOUT_MS);
    expect(next.signature).not.toBe("");
  });

  it("extends an unchanged running run, but never past the watch cap", () => {
    const run = { status: "running", live_steps: [step(1)] } as never;
    const first = nextPollDeadline({ now: 10_000, watchStartedAt: 0, currentDeadline: 0, previousSignature: "", run });
    const again = nextPollDeadline({ now: 20_000, watchStartedAt: 0, currentDeadline: first.deadline, previousSignature: first.signature, run });
    expect(again.deadline).toBe(Math.min(20_000 + STALL_TIMEOUT_MS, RUNNING_WATCH_CAP_MS));
    const late = nextPollDeadline({ now: RUNNING_WATCH_CAP_MS + 1, watchStartedAt: 0, currentDeadline: 42, previousSignature: first.signature, run });
    expect(late.deadline).toBe(42);
  });

  it("leaves the deadline alone for an unchanged run that is no longer running", () => {
    const next = nextPollDeadline({ now: 5_000, watchStartedAt: 0, currentDeadline: 777, previousSignature: progressSignature({ status: "awaiting_approval" } as never), run: { status: "awaiting_approval" } as never });
    expect(next.deadline).toBe(777);
  });

  it("lists the billing error codes that open the billing wall", () => {
    expect([...BILLING_ERROR_CODES].sort()).toEqual(["infra_quota_exceeded", "insufficient_credits", "quota_exceeded", "subscription_inactive"]);
  });
});
