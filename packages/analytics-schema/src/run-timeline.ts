// D19.M1.2 run timeline: one run's steps, model calls and tool calls as a timeline JSON document.
// Pure: the caller supplies the run and its steps (the agent DO reads them from run_traces). Long runs
// page; timing is stored as durations, so clock skew cannot make one negative.

export type TimelineStepKind = "model_call" | "tool_call" | "step";
export type TimelineStepStatus = "ok" | "error";
export type TimelineOutcome = "completed" | "failed" | "cancelled" | "running";

/** Maximum steps returned in one page (D19.4: a 2,000-step run pages instead of returning at once). */
export const MAX_TIMELINE_PAGE = 200;

export interface TimelineRunInput {
  runId: string;
  tenantId: string;
  spaceId: string;
  status: TimelineOutcome;
  startedAt: string;
  completedAt?: string | null;
}

export interface TimelineStepInput {
  kind: TimelineStepKind;
  name: string;
  startedAt: string;
  durationMs: number;
  status: TimelineStepStatus;
  errorCode?: string;
  model?: string;
  provider?: string;
  tokensIn?: number;
  tokensOut?: number;
  costUsdMicro?: number;
  ttftMs?: number;
}

export interface TimelineStep extends TimelineStepInput {
  index: number;
}

export interface RunTimeline {
  schema: "naelao.run-timeline.v1";
  runId: string;
  tenantId: string;
  spaceId: string;
  outcome: TimelineOutcome;
  startedAt: string;
  completedAt: string | null;
  totals: {
    steps: number;
    modelCalls: number;
    toolCalls: number;
    errors: number;
    tokensIn: number;
    tokensOut: number;
    costUsdMicro: number;
  };
  page: { offset: number; limit: number; total: number; nextOffset: number | null };
  steps: TimelineStep[];
}

export function buildRunTimeline(
  run: TimelineRunInput,
  steps: TimelineStepInput[],
  window: { offset: number; limit: number },
): RunTimeline {
  const offset = Math.max(0, Math.floor(window.offset));
  const limit = Math.min(MAX_TIMELINE_PAGE, Math.max(1, Math.floor(window.limit)));
  const totals = { steps: steps.length, modelCalls: 0, toolCalls: 0, errors: 0, tokensIn: 0, tokensOut: 0, costUsdMicro: 0 };
  for (const s of steps) {
    if (s.kind === "model_call") totals.modelCalls++;
    if (s.kind === "tool_call") totals.toolCalls++;
    if (s.status === "error") totals.errors++;
    totals.tokensIn += s.tokensIn ?? 0;
    totals.tokensOut += s.tokensOut ?? 0;
    totals.costUsdMicro += s.costUsdMicro ?? 0;
  }
  const pageSteps = steps.slice(offset, offset + limit).map((s, i) => ({ ...s, index: offset + i }));
  const nextOffset = offset + limit < steps.length ? offset + limit : null;
  return {
    schema: "naelao.run-timeline.v1",
    runId: run.runId,
    tenantId: run.tenantId,
    spaceId: run.spaceId,
    outcome: run.status,
    startedAt: run.startedAt,
    completedAt: run.completedAt ?? null,
    totals,
    page: { offset, limit, total: steps.length, nextOffset },
    steps: pageSteps,
  };
}

/** The fields of an agent DO trace step (run_traces) a timeline step is made from. */
export interface TraceTimelineSource {
  phase: string;
  name?: string | undefined;
  detail?: string | undefined;
  ok?: boolean | undefined;
  duration_ms?: number | undefined;
  input_tokens?: number | undefined;
  output_tokens?: number | undefined;
  model?: string | undefined;
  provider?: string | undefined;
  cost_usd?: number | undefined;
  ttft_ms?: number | undefined;
  error_code?: string | undefined;
  /** When the step was recorded, i.e. when it ended (ms since epoch). */
  ts: number;
}

/** "reason" is a model call and "run" a tool call; every other phase is a plain step. */
export function traceToTimelineStep(step: TraceTimelineSource): TimelineStepInput {
  const durationMs = Math.max(0, step.duration_ms ?? 0);
  return {
    kind: step.phase === "reason" ? "model_call" : step.phase === "run" ? "tool_call" : "step",
    name: step.name ?? step.phase,
    startedAt: new Date(step.ts - durationMs).toISOString(),
    durationMs,
    status: step.ok === false || step.phase === "give_up" ? "error" : "ok",
    ...(step.error_code ? { errorCode: step.error_code } : {}),
    ...(step.model ? { model: step.model } : {}),
    ...(step.provider ? { provider: step.provider } : {}),
    ...(step.input_tokens !== undefined ? { tokensIn: step.input_tokens } : {}),
    ...(step.output_tokens !== undefined ? { tokensOut: step.output_tokens } : {}),
    ...(step.cost_usd !== undefined ? { costUsdMicro: Math.round(step.cost_usd * 1_000_000) } : {}),
    ...(step.ttft_ms !== undefined ? { ttftMs: step.ttft_ms } : {}),
  };
}

const STEP_KINDS: readonly string[] = ["model_call", "tool_call", "step"];
const OUTCOMES: readonly string[] = ["completed", "failed", "cancelled", "running"];

/** Structural validation of a timeline document. Returns human-readable problems; [] means valid. */
export function validateRunTimeline(doc: unknown): string[] {
  const problems: string[] = [];
  if (!doc || typeof doc !== "object") return ["timeline is not an object"];
  const t = doc as Record<string, unknown>;
  if (t["schema"] !== "naelao.run-timeline.v1") problems.push("schema must be naelao.run-timeline.v1");
  for (const key of ["runId", "tenantId", "spaceId", "startedAt"]) {
    if (typeof t[key] !== "string" || (t[key] as string).length === 0) problems.push(`${key} must be a non-empty string`);
  }
  if (typeof t["outcome"] !== "string" || !OUTCOMES.includes(t["outcome"] as string)) problems.push("outcome must be a known outcome");
  const steps = Array.isArray(t["steps"]) ? (t["steps"] as unknown[]) : null;
  if (!steps) {
    problems.push("steps must be an array");
  } else {
    steps.forEach((raw, i) => {
      const s = raw as Record<string, unknown>;
      if (typeof s?.["kind"] !== "string" || !STEP_KINDS.includes(s["kind"] as string)) problems.push(`steps[${i}].kind is not a known step kind`);
      if (typeof s?.["durationMs"] !== "number" || (s["durationMs"] as number) < 0) problems.push(`steps[${i}].durationMs must be a non-negative number`);
      if (s?.["status"] !== "ok" && s?.["status"] !== "error") problems.push(`steps[${i}].status must be ok or error`);
    });
  }
  return problems;
}
