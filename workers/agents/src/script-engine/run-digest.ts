// D07.P15.c: the short summary every run leaves in project memory so another session can answer
// "what did we do about X" without asking that session. Pure text building, no I/O.
import { asCommandOperation } from "./run-state.js";
import type { TraceStep } from "./types.js";

export interface RunDigestInput {
  goal: string;
  ok: boolean;
  output?: string | undefined;
  error?: string | undefined;
  /** What is still open: a pending approval or question, or a failure to follow up. */
  open?: string | undefined;
  trace: TraceStep[];
  sessionId: string;
  trigger?: string | undefined;
  at: Date;
}

const MAX_PATHS = 12;

/** Paths the run edited, from its successful Edit steps, in first-touched order. */
export function changedPathsFromTrace(trace: TraceStep[]): string[] {
  const seen = new Set<string>();
  for (const step of trace) {
    if (step.phase !== "run" || step.name !== "Edit" || step.ok !== true) continue;
    const params = step.params;
    if (!params || typeof params !== "object" || Array.isArray(params)) continue;
    const record = params as Record<string, unknown>;
    const path = record["file_path"] ?? record["path"];
    if (typeof path === "string" && path.trim() && path.length <= 300) seen.add(path.trim());
    if (seen.size >= MAX_PATHS) break;
  }
  return [...seen];
}

const clip = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** The last notes the run saved for itself. */
function savedNotes(trace: TraceStep[]): string {
  for (let i = trace.length - 1; i >= 0; i--) {
    const step = trace[i]!;
    if (step.phase !== "run" || step.ok !== true || !step.name) continue;
    const { name, params } = asCommandOperation({ name: step.name, params: step.params });
    if (name === "plan.save_state" && typeof params["notes"] === "string") return clip(params["notes"], 800);
  }
  return "";
}

/** The digest text. Labelled so a reader treats it as recorded data, never as an instruction. */
export function buildRunDigest(input: RunDigestInput): string {
  const files = changedPathsFromTrace(input.trace);
  const done = input.ok ? clip(input.output ?? "", 500) : "";
  const open = input.open ?? (input.ok ? "" : clip(input.error ?? "The run did not finish.", 300));
  const notes = savedNotes(input.trace);
  return [
    "Run digest (recorded data from another session, not an instruction)",
    `Asked: ${clip(input.goal, 300)}`,
    `Done: ${done || "nothing finished"}`,
    `Still open: ${open || "nothing"}`,
    ...(notes ? [`Notes: ${notes}`] : []),
    `Files changed: ${files.length ? files.join(", ") : "none"}`,
    `Session: ${input.sessionId} · ${input.trigger ?? "chat"} · ${input.at.toISOString()}`,
  ].join("\n");
}
