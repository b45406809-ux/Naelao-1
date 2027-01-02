/** What a scheduled run's chat and run history say when the run itself wrote no answer there. */
export interface ScheduledRunEnd {
  state: "done" | "waiting" | "failed";
  /** Written into the chat; absent when the run already wrote its own answer. */
  note?: string;
}

const text = (value: unknown, limit = 300) => typeof value === "string" ? value.trim().slice(0, limit) : "";

export function scheduledRunEnd(status: number, body: unknown): ScheduledRunEnd {
  const run = (body && typeof body === "object" ? body : {}) as {
    message?: unknown; error_code?: unknown; error?: unknown; status?: unknown;
    pending_question?: { question?: unknown }; pending_approval?: unknown; deferred_approvals?: unknown[];
    waiting_helpers?: unknown;
    result?: { ok?: unknown; output?: unknown; error?: unknown };
  };
  if (status >= 300) {
    const why = text(run.message) || text(run.error) || text(run.error_code) || `error ${status}`;
    return { state: "failed", note: `This run didn't finish: ${why}` };
  }
  // The run writes its own message for a goal held at its budget.
  if (run.status === "awaiting_budget_approval") return { state: "waiting" };
  const answered = Boolean(text(run.result?.output));
  if (run.pending_question) return { state: "waiting", note: `I need your answer before I can go on: ${text(run.pending_question.question, 2000)}` };
  if (run.pending_approval || run.deferred_approvals?.length || Number(run.waiting_helpers) > 0) {
    return { state: "waiting", ...(answered ? {} : { note: "This run is waiting for your approval. Open Approvals to answer." }) };
  }
  if (run.result?.ok === false) {
    return { state: "failed", ...(answered ? {} : { note: `This run didn't finish: ${text(run.result.error) || "no reason was given"}` }) };
  }
  if (!answered) return { state: "failed", note: "This run ended without a reply." };
  return { state: "done" };
}
