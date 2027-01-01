import type { AgentRun, LiveRunStep } from "@/lib/api";
import { currentLocale, t } from "@/lib/i18n/translator";
import { userFacingErrorMessage } from "@/lib/user-facing-errors";
import { BILLING_ERROR_CODES } from "@/lib/run-poll-progress";
import { resolveFinalAnswer } from "./stream-render";

// D22.W8: decision logic for following a run, lifted out of Chat.tsx streamRun, attachToRun and watchForResume.
// The component owns the state, refs, timers and network calls; these functions decide what happens next.

/** How often an approval's continuation is looked up after the person approves. */
export const RESUME_POLL_INTERVAL_MS = 1500;
/** How long the continuation lookup keeps trying before giving up. */
export const RESUME_WINDOW_MS = 20_000;

export type RunStreamFrame = {
  type: string;
  content?: string;
  offset?: number;
  run_id?: string;
  message?: string;
  steps?: LiveRunStep[];
  status?: AgentRun["status"];
  final_answer?: string;
  error?: string;
  error_code?: string;
  pending_approval?: AgentRun["pending_approval"];
  pending_question?: AgentRun["pending_question"];
  deferred_approvals?: AgentRun["deferred_approvals"];
};

/** Parses one SSE data frame. Malformed chunks return null and are ignored by the caller. */
export function parseRunStreamFrame(raw: string): RunStreamFrame | null {
  try {
    return JSON.parse(raw) as RunStreamFrame;
  } catch {
    return null;
  }
}

/** A run stream is opened once per run id, whichever path asks first. */
export function shouldOpenRunStream(attachedRunId: string | null | undefined, runId: string): boolean {
  return attachedRunId !== runId;
}

export type DoneFailure =
  | { kind: "billing"; code: string; message: string }
  | { kind: "error"; message: string };

export type DonePlan = {
  lastRun: { id: string; status: NonNullable<RunStreamFrame["status"]>; final_answer: string };
  /** The answer to finalise into the chat, or null when the run has nothing to show as an answer. */
  answerText: string | null;
  finalize: boolean;
  failure: DoneFailure | null;
  /** Whether the live state for this session must be refreshed after a failed run. */
  handleLiveFailure: boolean;
  /** Still-open approvals from a failed run, shown beside the failure so they do not vanish. */
  deferredApprovals: RunStreamFrame["deferred_approvals"] | null;
};

/**
 * Decides what a "done" frame means. The backend sends done for completed, failed, cancelled and
 * awaiting_approval alike, so the real status decides between an answer and a failure.
 */
export function planDoneFrame(input: {
  data: RunStreamFrame;
  runId: string;
  accumulated: string;
  isUserStopped: (text: string | undefined) => boolean;
}): DonePlan {
  const { data, runId, accumulated } = input;
  const status = data.status ?? "completed";
  const answerText = resolveFinalAnswer(data.final_answer, accumulated);
  const plan: DonePlan = {
    lastRun: { id: data.run_id ?? runId, status, final_answer: data.final_answer ?? accumulated },
    answerText: answerText || null,
    finalize: (status === "completed" || status === "awaiting_approval") && Boolean(answerText),
    failure: null,
    handleLiveFailure: false,
    deferredApprovals: null,
  };
  if (status === "failed" || status === "cancelled") {
    if (!input.isUserStopped(data.error)) {
      plan.failure = data.error_code && BILLING_ERROR_CODES.has(data.error_code)
        ? { kind: "billing", code: data.error_code, message: (currentLocale() === "en" ? data.error : null) ?? t("run.limit") }
        : { kind: "error", message: userFacingErrorMessage(data.error, data.error_code, t("run.failed")) };
    }
    plan.handleLiveFailure = true;
    if (data.deferred_approvals?.length) plan.deferredApprovals = data.deferred_approvals;
  }
  return plan;
}

/** Decides the next step of the approval continuation lookup. */
export function nextResumeStep(input: { resumedRunId: string | null | undefined; now: number; deadline: number }):
  | { action: "attach"; runId: string }
  | { action: "retry"; delayMs: number }
  | { action: "stop" } {
  if (input.resumedRunId) return { action: "attach", runId: input.resumedRunId };
  if (input.now < input.deadline) return { action: "retry", delayMs: RESUME_POLL_INTERVAL_MS };
  return { action: "stop" };
}

/** On mount, a run still running is followed live; one that already resolved only updates the stats. */
export function planMountedRun(run: Pick<AgentRun, "status">): { action: "attach" } | { action: "settle" } {
  return run.status === "running" ? { action: "attach" } : { action: "settle" };
}
