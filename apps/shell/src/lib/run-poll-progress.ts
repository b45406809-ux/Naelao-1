// D22.W8: the run-polling policy that Chat.tsx's pollUntilDone used inline. Pure functions so the stall
// window, the watch cap and the progress signature can be tested without mounting the chat.

export const POLL_INTERVAL_MS = 1500;
// A run that makes no visible progress for this long is handed to the background notice path.
export const STALL_TIMEOUT_MS = 120_000;
// Even a run that keeps producing progress is not watched forever by this tab.
export const RUNNING_WATCH_CAP_MS = 30 * 60_000;

// Billing failures open the billing wall instead of a generic error.
export const BILLING_ERROR_CODES: ReadonlySet<string> = new Set(["insufficient_credits", "subscription_inactive", "quota_exceeded", "infra_quota_exceeded"]);

interface PollRunSnapshot {
  status: string;
  live_steps?: ReadonlyArray<{ seq: number; phase: string; name?: string | null; ok?: boolean | null; duration_ms?: number | null; tokens?: number | null; detail?: string | null }> | null;
  partial_answer?: string | null;
  final_answer?: string | null;
}

// A signature of the last progress seen: step count, the latest step's identity and content, and the reply
// length. The server caps live_steps, so length alone stops changing; the latest step is included as well.
export function progressSignature(run: PollRunSnapshot): string {
  const growing = run.partial_answer ?? run.final_answer;
  const lastStep = run.live_steps?.[run.live_steps.length - 1];
  const stepSig = lastStep
    ? `${lastStep.seq}|${lastStep.phase}|${lastStep.name ?? ""}|${lastStep.ok ?? ""}|${lastStep.duration_ms ?? ""}|${lastStep.tokens ?? ""}|${(lastStep.detail ?? "").length}`
    : "";
  return `${run.live_steps?.length ?? 0}:${stepSig}:${(growing ?? "").length}`;
}

// Moves the stall deadline. New progress gives a full window. An unchanged run that is still queued or running
// gets a window capped at the watch cap. Anything else keeps the current deadline.
export function nextPollDeadline(input: {
  now: number;
  watchStartedAt: number;
  currentDeadline: number;
  previousSignature: string;
  run: PollRunSnapshot;
}): { deadline: number; signature: string } {
  const signature = progressSignature(input.run);
  if (signature !== input.previousSignature) {
    return { deadline: input.now + STALL_TIMEOUT_MS, signature };
  }
  const moving = input.run.status === "running" || input.run.status === "queued";
  if (moving && input.now - input.watchStartedAt < RUNNING_WATCH_CAP_MS) {
    return { deadline: Math.min(input.now + STALL_TIMEOUT_MS, input.watchStartedAt + RUNNING_WATCH_CAP_MS), signature };
  }
  return { deadline: input.currentDeadline, signature };
}
