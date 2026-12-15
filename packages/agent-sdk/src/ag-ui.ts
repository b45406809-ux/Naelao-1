// AG-UI (https://docs.ag-ui.com) events for a Naelao run, so any AG-UI client (CopilotKit and others) can
// follow a run: text as it is written, tool calls with their arguments and results, steps, state, and
// Naelao's own cards as CUSTOM events. Naelao's chat uses the same events.
//
// The agents worker polls a run and hands each snapshot to `createAgUiTranslator().push`, which returns
// only what changed since the last snapshot. Snapshots are the existing run body (status, live_steps,
// partial_answer, final_answer, pending_approval, ...), so no run code changes to speak AG-UI.

import { validateUiRender, type UiRender } from "./generative-ui.js";

interface Base { timestamp?: number }
export type AgUiEvent = Base & (
  | { type: "RUN_STARTED"; threadId: string; runId: string }
  | { type: "RUN_FINISHED"; threadId: string; runId: string; result?: unknown }
  | { type: "RUN_ERROR"; message: string; code?: string }
  | { type: "STEP_STARTED"; stepName: string }
  | { type: "STEP_FINISHED"; stepName: string }
  | { type: "TEXT_MESSAGE_START"; messageId: string; role: "assistant" }
  | { type: "TEXT_MESSAGE_CONTENT"; messageId: string; delta: string }
  | { type: "TEXT_MESSAGE_END"; messageId: string }
  | { type: "TOOL_CALL_START"; toolCallId: string; toolCallName: string; parentMessageId?: string }
  | { type: "TOOL_CALL_ARGS"; toolCallId: string; delta: string }
  | { type: "TOOL_CALL_END"; toolCallId: string }
  | { type: "TOOL_CALL_RESULT"; messageId: string; toolCallId: string; content: string; role: "tool" }
  | { type: "STATE_SNAPSHOT"; snapshot: Record<string, unknown> }
  | { type: "CUSTOM"; name: string; value: unknown }
);

/** CUSTOM event names Naelao sends. */
export const NAELAO_AG_UI_CUSTOM = {
  /** A generative-UI render from the ui.render tool: value is a UiRender. */
  ui: "naelao.ui",
  /** A run step with Naelao's full detail (thinking, narration, message): value is the step. */
  activity: "naelao.activity",
  /** The run is waiting on an approval or a question: value is { pending_approval?, pending_question?, deferred_approvals? }. */
  waiting: "naelao.waiting",
} as const;

export interface RunSnapshotStep {
  seq: number;
  phase: string;
  name?: string;
  ok?: boolean;
  params?: unknown;
  output?: string;
  partial?: boolean;
  [key: string]: unknown;
}

export interface RunSnapshot {
  status: string;
  live_steps?: RunSnapshotStep[];
  partial_answer?: string | null;
  final_answer?: string | null;
  error?: string | null;
  error_code?: string | null;
  pending_approval?: unknown;
  pending_question?: unknown;
  deferred_approvals?: unknown[];
}

const TERMINAL = new Set(["completed", "failed", "cancelled", "awaiting_approval"]);

export function isTerminalRunStatus(status: string): boolean {
  return TERMINAL.has(status);
}

/** The app-tool call a paused run is waiting on, if any (see app-tools.ts). */
export function appToolCallOf(pendingQuestion: unknown): { call_id: string; name: string; args: Record<string, unknown>; source: string } | null {
  if (!pendingQuestion || typeof pendingQuestion !== "object") return null;
  const call = (pendingQuestion as { app_tool?: unknown }).app_tool as { call_id?: unknown; name?: unknown; args?: unknown; source?: unknown } | undefined;
  if (!call || typeof call.call_id !== "string" || typeof call.name !== "string") return null;
  const args = call.args && typeof call.args === "object" && !Array.isArray(call.args) ? call.args as Record<string, unknown> : {};
  return { call_id: call.call_id, name: call.name, args, source: typeof call.source === "string" ? call.source : "ag-ui" };
}

/** Turns successive run snapshots into AG-UI events. One translator per stream. */
export function createAgUiTranslator(input: { threadId: string; runId: string; now?: () => number }) {
  const { threadId, runId } = input;
  const now = input.now ?? Date.now;
  const messageId = `${runId}:answer`;
  const sentSteps = new Map<number, string>();
  const startedTools = new Set<number>();
  const endedTools = new Set<number>();
  const rendered = new Set<string>();
  let started = false;
  let textOpen = false;
  let sentText = "";
  let lastState = "";
  let finished = false;

  function push(run: RunSnapshot): AgUiEvent[] {
    if (finished) return [];
    const out: AgUiEvent[] = [];
    const emit = (event: AgUiEvent) => out.push({ ...event, timestamp: now() });
    if (!started) { started = true; emit({ type: "RUN_STARTED", threadId, runId }); }

    for (const step of run.live_steps ?? []) {
      const key = JSON.stringify(step);
      if (sentSteps.get(step.seq) === key) continue;
      sentSteps.set(step.seq, key);
      emit({ type: "CUSTOM", name: NAELAO_AG_UI_CUSTOM.activity, value: step });
      const toolCallId = `${runId}:${step.seq}`;
      if (step.phase === "run" && step.name) {
        if (!startedTools.has(step.seq)) {
          startedTools.add(step.seq);
          emit({ type: "TOOL_CALL_START", toolCallId, toolCallName: step.name, parentMessageId: messageId });
          emit({ type: "TOOL_CALL_ARGS", toolCallId, delta: JSON.stringify(step.params ?? {}) });
        }
        if (!step.partial && step.ok !== undefined && !endedTools.has(step.seq)) {
          endedTools.add(step.seq);
          emit({ type: "TOOL_CALL_END", toolCallId });
          if (step.output !== undefined || step.ok === false) {
            emit({ type: "TOOL_CALL_RESULT", messageId: `${toolCallId}:result`, toolCallId, role: "tool", content: step.output ?? String(step.detail ?? "failed") });
          }
          if (step.name === "ui.render" && step.ok) {
            const checked = validateUiRender(step.params);
            const renderKey = checked.ok ? JSON.stringify(checked.render) : "";
            if (checked.ok && !rendered.has(renderKey)) {
              rendered.add(renderKey);
              emit({ type: "CUSTOM", name: NAELAO_AG_UI_CUSTOM.ui, value: checked.render satisfies UiRender });
            }
          }
        }
      } else if (!step.partial) {
        const stepName = step.name ? `${step.phase}:${step.name}` : step.phase;
        emit({ type: "STEP_STARTED", stepName });
        emit({ type: "STEP_FINISHED", stepName });
      }
    }

    const answer = run.final_answer || run.partial_answer || "";
    if (answer.length > sentText.length && answer.startsWith(sentText)) {
      if (!textOpen) { textOpen = true; emit({ type: "TEXT_MESSAGE_START", messageId, role: "assistant" }); }
      emit({ type: "TEXT_MESSAGE_CONTENT", messageId, delta: answer.slice(sentText.length) });
      sentText = answer;
    }

    const state = JSON.stringify({ status: run.status, steps: sentSteps.size });
    if (state !== lastState) { lastState = state; emit({ type: "STATE_SNAPSHOT", snapshot: { status: run.status, steps: sentSteps.size } }); }

    if (isTerminalRunStatus(run.status)) {
      finished = true;
      if (textOpen) emit({ type: "TEXT_MESSAGE_END", messageId });
      // An app tool is a standard AG-UI frontend tool call: the client runs it, then sends a `tool`
      // message with this toolCallId, which resumes the run.
      const appTool = appToolCallOf(run.pending_question);
      if (appTool) {
        emit({ type: "TOOL_CALL_START", toolCallId: appTool.call_id, toolCallName: appTool.name, parentMessageId: messageId });
        emit({ type: "TOOL_CALL_ARGS", toolCallId: appTool.call_id, delta: JSON.stringify(appTool.args ?? {}) });
        emit({ type: "TOOL_CALL_END", toolCallId: appTool.call_id });
      } else if (run.status === "awaiting_approval" || run.pending_approval || run.pending_question || run.deferred_approvals?.length) {
        emit({ type: "CUSTOM", name: NAELAO_AG_UI_CUSTOM.waiting, value: {
          ...(run.pending_approval ? { pending_approval: run.pending_approval } : {}),
          ...(run.pending_question ? { pending_question: run.pending_question } : {}),
          ...(run.deferred_approvals?.length ? { deferred_approvals: run.deferred_approvals } : {}),
        } });
      }
      if (run.status === "failed") emit({ type: "RUN_ERROR", message: run.error || "The run failed.", ...(run.error_code ? { code: run.error_code } : {}) });
      else emit({ type: "RUN_FINISHED", threadId, runId, result: { status: run.status, final_answer: run.final_answer ?? null } });
    }
    return out;
  }

  return { push, get finished() { return finished; } };
}

/** One AG-UI event as a Server-Sent Events frame. */
export function agUiSseFrame(event: AgUiEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}
