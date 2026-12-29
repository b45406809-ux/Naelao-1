// How a run's recorded steps become rows: labels, start and finish merged, tool calls grouped under the message that introduced them.

import type { LiveRunStep } from "@/lib/api";

export function stepLabel(step: LiveRunStep, active: boolean): string {
  switch (step.phase) {
    case "run":
      return step.name ? `${active ? "Running" : "Ran"} ${step.name}` : active ? "Running a tool" : "Ran a tool";
    case "reason":
      if (active) return "Thinking";
      if (step.detail === "run") return "Decided to use a tool";
      if (step.detail === "answer") return "Wrote a reply";
      if (step.detail === "distill") return "Wrote a new reusable script";
      if (step.detail === "patch") return "Repaired a script";
      return "Thinking";
    case "observe":
      return "Checked the situation";
    case "find":
      return "Looked for a tool or skill";
    case "gate":
      return "Picked how to do it";
    case "answer":
      return "Wrote the final answer";
    case "give_up":
      return step.detail ? `Gave up: ${step.detail}` : "Gave up";
    default:
      return step.detail ?? step.phase;
  }
}

/** One live-progress checkpoint fires TWICE for a "reason"/"run" step — once right before it
 *  starts (name/detail set, no duration_ms/tokens yet) and once when it completes (the same
 *  phase+name, now with duration_ms/tokens/ok) — see loop.ts's `onProgress` doc. In between, a
 *  reasoning step is UPDATED IN PLACE as the model writes (`partial`), so the growing sentence
 *  arrives as one row rather than one row per fragment. Persisted trace steps carry only the
 *  completed half, so this is a no-op pass-through for them; for a live feed it collapses each
 *  start(/partials)+complete run into ONE row and marks whichever step is still only half-arrived
 *  as `active` (currently in flight). */
export function mergeSteps(raw: LiveRunStep[]): { step: LiveRunStep; active: boolean }[] {
  const merged: { step: LiveRunStep; active: boolean }[] = [];
  for (const s of raw) {
    const prev = merged[merged.length - 1];
    const completesPrev =
      prev?.active &&
      prev.step.phase === s.phase &&
      (s.phase !== "run" || prev.step.name === s.name) &&
      prev.step.duration_ms === undefined &&
      s.duration_ms !== undefined;
    if (completesPrev) {
      // Carry forward text the in-flight row had accumulated but the completed one didn't report.
      // A model that streamed a status or a message and then failed to repeat it on the final
      // chunk should not have its own words disappear the instant the step finishes.
      const narration = s.narration ?? prev.step.narration;
      const message = s.message ?? prev.step.message;
      merged[merged.length - 1] = {
        step: { ...s, ...(narration ? { narration } : {}), ...(message ? { message } : {}) },
        active: false,
      };
    } else {
      const active = s.partial === true || (s.duration_ms === undefined && (s.phase === "reason" || s.phase === "run"));
      merged.push({ step: s, active });
    }
  }
  return merged;
}

/**
 * One item in the grouped rendering: a standalone loop-bookkeeping row (observe/find/gate), a real
 * MESSAGE the model wrote to the person, or a SEGMENT of consecutive tool-call activity.
 *
 * This is Claude Code's own shape, and it depends on the model writing two different things per
 * action (see reasoner.ts's DOING_PARAM / SAY_PARAM):
 *
 *   message ("I'll check whether p1 already has a thread")
 *   ├─ 3 tools · 1 thought        ← one collapsible; inside it the per-action status line
 *   message ("There was no thread, so I'm creating one and greeting the agent")
 *   └─ 2 tools
 *   …then the final answer, rendered as the message bubble by the caller.
 *
 * A `message` is permanent and breaks the segment — it is the model deciding this is a moment
 * worth telling the person about. A `narration` is the per-action STATUS and is overridden by the
 * next action's own within the same segment, because fifteen "let me check…" lines stacked up is
 * exactly the wall of noise this replaced: nobody scrolls back to read a status.
 */
export type ToolRow = { step: LiveRunStep; active: boolean; idx: number };
export type ThoughtRow = { step: LiveRunStep; idx: number };

export type WorkerCall = {
  workerId: string;
  operation?: string;
  taskParams?: unknown;
};

export function workerCallInfo(params: unknown): WorkerCall | null {
  if (!params || typeof params !== "object") return null;
  const record = params as Record<string, unknown>;
  if (typeof record.worker_id === "string") {
    const task = record.task && typeof record.task === "object" ? record.task as Record<string, unknown> : undefined;
    return {
      workerId: record.worker_id,
      ...(typeof task?.operation === "string" ? { operation: task.operation } : {}),
      ...(task?.params !== undefined ? { taskParams: task.params } : {}),
    };
  }
  const command = [record.commands, record.command, record.cmd].find((value): value is string => typeof value === "string");
  if (!command) return null;
  const match = command.match(/\bnaelao\s+worker\s+(\S+)\s+(\S+)/i);
  if (!match) return null;
  return { workerId: match[1]!, ...(match[2] ? { operation: match[2] } : {}) };
}

/** Keep the activity UI focused on the argument the tool received. Bash's JSON envelope is an
 * implementation detail and made the trace look like a raw protocol dump. */
export function displayToolParams(params: unknown): string | null {
  if (params === undefined || params === null) return null;
  if (typeof params === "string") return params;
  if (typeof params === "object") {
    const record = params as Record<string, unknown>;
    for (const key of ["commands", "command", "cmd"]) {
      if (typeof record[key] === "string") return record[key] as string;
    }
    const worker = workerCallInfo(params);
    if (worker) {
      const suffix = worker.taskParams === undefined ? "" : ` ${JSON.stringify(worker.taskParams)}`;
      return `${worker.workerId}${worker.operation ? ` · ${worker.operation}` : ""}${suffix}`;
    }
    try { return JSON.stringify(params, null, 2); } catch { return null; }
  }
  return String(params);
}
export type Grouped =
  | { kind: "plain"; step: LiveRunStep; active: boolean; idx: number }
  | { kind: "message"; text: string; active: boolean; idx: number }
  | {
      kind: "segment";
      narration?: string;
      narrationActive: boolean;
      tools: ToolRow[];
      thoughts: ThoughtRow[];
      anyActive: boolean;
      startIdx: number;
    };

export function groupSteps(merged: { step: LiveRunStep; active: boolean }[]): Grouped[] {
  const out: Grouped[] = [];
  let current: Extract<Grouped, { kind: "segment" }> | null = null;
  const closeSegment = () => {
    if (current && (current.tools.length > 0 || current.thoughts.length > 0 || current.narration)) out.push(current);
    current = null;
  };
  merged.forEach(({ step, active }, idx) => {
    if (step.phase === "observe" || step.phase === "find") {
      closeSegment();
      out.push({ kind: "plain", step, active, idx });
      return;
    }
    // Two different things share the "gate" phase. The once-per-run "chose an approach" gate
    // (e.g. "Chose approach: L3") has no `name` — it's a standalone line before any segment
    // starts. A per-ACTION gate (`name` set: the run was parked pending approval, or skipped
    // because the step budget ran out) is treated below as a row INSIDE the current segment,
    // not here — closing the segment on it, as this used to, orphaned the narration that
    // described that exact action ("Reading the report…") with no table underneath it at all,
    // since the action never got a "run" trace entry to sit in one.
    if (step.phase === "gate" && !step.name) {
      closeSegment();
      out.push({ kind: "plain", step, active, idx });
      return;
    }
    if (step.phase === "answer" || step.phase === "give_up") {
      // Terminal for this segment — the reply/give-up text is rendered by the caller (the
      // message bubble / error banner), not as a row here.
      closeSegment();
      return;
    }
    // A real message comes BEFORE the action it introduces: the model writes both on the same
    // turn, and the message is its orientation for what it is about to do. So it closes whatever
    // run of tool calls preceded it and the following action starts a fresh one.
    if (step.message) {
      closeSegment();
      out.push({ kind: "message", text: step.message, active, idx });
    }
    if (!current) current = { kind: "segment", narrationActive: false, tools: [], thoughts: [], anyActive: false, startIdx: idx };
    if (step.narration) {
      current.narration = step.narration; // latest wins — a status, not a log
      current.narrationActive = active;
    }
    if (step.phase === "reason" && step.thinking) current.thoughts.push({ step, idx });
    // A per-action gate row (parked / skipped) goes in the table alongside real tool calls — the
    // model committed to this action and it was recorded, it just didn't get to run.
    if (step.phase === "run" || (step.phase === "gate" && step.name)) current.tools.push({ step, active, idx });
    if (active) current.anyActive = true;
  });
  closeSegment();
  return out;
}

export function segmentHeader(seg: Extract<Grouped, { kind: "segment" }>): string {
  const runRows = seg.tools.filter((t) => t.step.phase !== "gate");
  const gateRows = seg.tools.filter((t) => t.step.phase === "gate");
  const activeTools = runRows.filter((t) => t.active).length;
  const doneTools = runRows.length - activeTools;
  const totalTools = runRows.length;
  let toolPart: string | null = null;
  if (activeTools > 0 && doneTools === 0) {
    toolPart = `${activeTools} tool${activeTools === 1 ? "" : "s"} running`;
  } else if (totalTools > 0) {
    toolPart = `${totalTools} tool${totalTools === 1 ? "" : "s"}`;
  }
  const thoughtPart = seg.thoughts.length > 0 ? `${seg.thoughts.length} thought${seg.thoughts.length === 1 ? "" : "s"}` : null;
  // Parked/skipped actions (see groupSteps) count separately — nothing actually ran for them,
  // so folding them into "N tools" would overstate what happened.
  const gatePart = gateRows.length > 0 ? `${gateRows.length} waiting` : null;
  return [toolPart, thoughtPart, gatePart].filter(Boolean).join(" · ") || (seg.anyActive ? "Thinking" : "Working");
}

export function pendingRowLabel(detail: string | undefined): string {
  switch (detail) {
    case "deferred_pending_approval":
    case "awaiting_approval":
      return "waiting for approval";
    case "skipped_final_step":
      return "skipped — ran out of time";
    default:
      return "paused";
  }
}

