"use client";

// How a run got to its answer: tool calls and thoughts, folded under what the bot said it was doing.

import { dateLocale } from "@/lib/i18n/translator";
import * as React from "react";
import { getAgentRunTrace, type LiveRunStep, type SessionCredentials } from "@/lib/api";
import { ansiSegments, foldTerminalOutput, terminalText } from "@/lib/terminal-output";
import { Ring } from "../kit";
import { setReplayTarget } from "../panels/replay-target";
import { useSessionIfAny } from "../shell/SessionContext";
import { Markdown } from "./Markdown";
import { t } from "@/lib/i18n/screens/chat";
import { displayToolParams, groupSteps, mergeSteps, pendingRowLabel, segmentHeader, stepLabel, workerCallInfo, type ToolRow } from "./steps";

export function TerminalBlock({ command, output, failed, active }: { command?: string | undefined; output?: string | undefined; failed?: boolean | undefined; active?: boolean | undefined }) {
  const [open, setOpen] = React.useState(false);
  const cleaned = React.useMemo(() => terminalText(output ?? ""), [output]);
  const folded = React.useMemo(() => foldTerminalOutput(cleaned), [cleaned]);
  const fold = folded.folded && !active;
  return (
    <div className="n-pre" role="log" aria-label={t("chat.steps.output")} aria-live={active ? "polite" : "off"}>
      {command && <div><span className="n-grey">$ </span>{command}</div>}
      {output && <div style={failed ? { color: "var(--ring-fail)" } : undefined}>{ansiSegments(fold && !open ? folded.preview : cleaned).map((part, index) => <span key={index} style={{ color: part.color, fontWeight: part.bold ? 700 : undefined }}>{part.text}</span>)}</div>}
      {fold && <button type="button" className="n-link" aria-expanded={open} onClick={() => setOpen((value) => !value)}>{open ? t("chat.steps.less") : t("chat.steps.more", { count: folded.hiddenLines, shown: folded.hiddenLines.toLocaleString(dateLocale()) })}</button>}
    </div>
  );
}

function ToolLine({ row }: { row: ToolRow }) {
  const { step, active } = row;
  const waiting = step.phase === "gate";
  const failed = !waiting && step.ok === false;
  const worker = workerCallInfo(step.params);
  const params = displayToolParams(step.params);
  const result = failed ? step.detail : step.output;
  const label = worker ? `${worker.workerId}${worker.operation ? ` · ${worker.operation}` : ""}` : step.name ?? t("chat.steps.tool");
  return (
    <details className="n-details" style={{ fontSize: 12 }}>
      <summary style={{ minHeight: 30, fontWeight: 400 }}><Ring size={14} state={active ? "running" : waiting ? "waiting" : failed ? "failed" : "done"} />{label}{waiting ? <span className="n-grey">{pendingRowLabel(step.detail)}</span> : step.duration_ms !== undefined ? <span className="n-grey">{step.duration_ms < 1000 ? `${step.duration_ms} ms` : `${(step.duration_ms / 1000).toFixed(1)} s`}</span> : null}</summary>
      <div className="n-stack" style={{ gap: 6, paddingBottom: 8 }}>
        {step.name === "Bash" && !worker && !waiting ? <TerminalBlock command={params ?? undefined} output={result} failed={failed} active={active} />
          : <>{params && <pre className="n-pre">{params}</pre>}{result && <pre className="n-pre">{result}</pre>}</>}
        {!params && !result && <span className="n-grey">{t("chat.steps.nothing")}</span>}
      </div>
    </details>
  );
}

export function Steps({ steps, live }: { steps: LiveRunStep[]; live?: boolean }) {
  const groups = React.useMemo(() => groupSteps(mergeSteps(steps)), [steps]);
  if (groups.length === 0) return null;
  return (
    <div className="n-stack" style={{ gap: 4 }}>
      {groups.map((group, index) => group.kind === "plain" ? <span key={index} className="n-small n-grey">{stepLabel(group.step, group.active)}{group.step.phase === "gate" && group.step.detail ? `: ${group.step.detail}` : ""}</span>
        : group.kind === "message" ? <div key={index} className="n-bubble"><Markdown text={group.text} /></div>
          : <details key={index} className="n-details" style={{ fontSize: 12 }} open={live && group.anyActive}>
            <summary style={{ minHeight: 30, fontWeight: 500 }}>{group.anyActive && <Ring state="running" size={14} />}{group.narration ?? segmentHeader(group)}</summary>
            <div style={{ paddingInlineStart: 10, borderInlineStart: "1.5px solid var(--line)" }}>
              {group.thoughts.map((row) => <details key={`t${row.idx}`} className="n-details"><summary style={{ minHeight: 30, fontWeight: 400 }}>{t("chat.steps.thought")}</summary><p className="n-grey" style={{ whiteSpace: "pre-wrap", paddingBottom: 8 }}>{row.step.thinking}</p></details>)}
              {group.tools.map((row) => <ToolLine key={row.idx} row={row} />)}
            </div>
          </details>)}
    </div>
  );
}

/** "How it got there" under a reply. Loads the saved steps only when opened. */
export function SavedSteps({ steps, spaceId, sessionId, runId, session }: { steps?: LiveRunStep[] | undefined; spaceId: string; sessionId: string | null; runId?: string | undefined; session: SessionCredentials }) {
  const [saved, setSaved] = React.useState<LiveRunStep[] | null>(null);
  const [state, setState] = React.useState<"idle" | "loading" | "failed">("idle");
  const shown = steps?.length ? steps : saved;
  const tools = useSessionIfAny();
  if (!steps?.length && (!runId || !sessionId)) return null;
  return (
    <details className="n-details" style={{ fontSize: 12 }} onToggle={(event) => {
      if (!event.currentTarget.open || shown || state === "loading" || !runId || !sessionId) return;
      setState("loading");
      getAgentRunTrace(spaceId, sessionId, runId, session).then((next) => { setSaved(next); setState("idle"); }).catch(() => setState("failed"));
    }}>
      <summary style={{ minHeight: 26, fontWeight: 400, color: "var(--grey)" }}>{t("chat.steps.how")}</summary>
      {tools && runId && sessionId && <button type="button" className="n-link" style={{ display: "block" }} onClick={() => { setReplayTarget({ spaceId, chatId: sessionId, runId }); tools.openPanel("replay"); }}>{t("chat.replay.open")}</button>}
      {shown ? (shown.length ? <Steps steps={shown} /> : <span className="n-grey">{t("chat.steps.none")}</span>) : state === "failed" ? <span className="n-grey">{t("chat.steps.loadFailed")}</span> : <span className="n-grey">{t("chat.loading")}</span>}
    </details>
  );
}
