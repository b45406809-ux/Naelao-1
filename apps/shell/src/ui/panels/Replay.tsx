"use client";

// P30.02: steps through the saved record of a past run. It only reads the record: nothing is run again, and
// everything is shown as plain text, so no picture or link in it reaches an outside address.

import * as React from "react";
import { getAgentRunRecord } from "@/lib/api";
import { dateLocale } from "@/lib/i18n/translator";
import { useNames } from "./people/parts";
import { t } from "@/lib/i18n/screens/chat";
import { displayToolParams, mergeSteps, stepLabel } from "../chat/steps";
import { Button, Failed, Loading, useLoad } from "../kit";
import type { PanelProps } from "./registry";
import { useReplayTarget } from "./replay-target";

export default function Replay({ spaceId, session }: PanelProps) {
  const target = useReplayTarget();
  const shown = target?.spaceId === spaceId ? target : null;
  const [at, setAt] = React.useState(0);
  React.useEffect(() => setAt(0), [shown?.runId]);
  const { data, error, reload } = useLoad(() => shown ? getAgentRunRecord(spaceId, shown.chatId, shown.runId, session) : Promise.resolve(null), [spaceId, shown?.chatId, shown?.runId]);
  // The run's own steps, then each helper's, under its task.
  const steps = React.useMemo(() => [
    ...mergeSteps(data?.trace ?? []).map((row) => ({ step: row.step, helper: "" })),
    ...(data?.helpers ?? []).flatMap((helper) => mergeSteps(helper.trace).map((row) => ({ step: row.step, helper: helper.goal }))),
  ], [data]);
  const { person } = useNames({ spaceId, session });

  if (!shown) return <p className="n-grey">{t("chat.replay.pick")}</p>;
  if (error) return <Failed onRetry={() => void reload()}>{t("chat.steps.loadFailed")}</Failed>;
  if (!data) return <Loading />;
  const index = Math.min(at, steps.length - 1);
  const current = steps[index];
  const step = current?.step;
  if (!step) return <p className="n-grey">{t("chat.steps.none")}</p>;
  const params = displayToolParams(step.params);
  const failed = step.phase !== "gate" && step.ok === false;
  return (
    <div className="n-stack" style={{ gap: 8 }}>
      <div className="n-card-end" style={{ justifyContent: "space-between" }}>
        <Button size="small" tone="line" disabled={index === 0} onClick={() => setAt(index - 1)}>{t("chat.replay.back")}</Button>
        <span className="n-small n-grey" role="status">{t("chat.replay.step", { at: index + 1, of: steps.length })}</span>
        <Button size="small" tone="line" disabled={index >= steps.length - 1} onClick={() => setAt(index + 1)}>{t("chat.replay.next")}</Button>
      </div>
      {current.helper && <span className="n-small n-grey">{t("chat.replay.helper", { task: current.helper })}</span>}
      <strong>{step.name ?? stepLabel(step, false)}</strong>
      {step.marks?.includes("outside") && <span className="n-small n-grey">{t("chat.replay.outside")}</span>}
      {step.marks?.includes("private") && <span className="n-small n-grey">{t("chat.replay.private")}</span>}
      {step.narration && <span className="n-grey">{step.narration}</span>}
      {step.message && <p style={{ whiteSpace: "pre-wrap" }}>{step.message}</p>}
      {step.thinking && <p className="n-grey" style={{ whiteSpace: "pre-wrap" }}>{step.thinking}</p>}
      {params && <pre className="n-pre">{params}</pre>}
      {step.output && <pre className="n-pre">{step.output}</pre>}
      {step.detail && <span style={failed ? { color: "var(--ring-fail)" } : undefined}>{step.detail}</span>}
      {data.approvals?.map((approval, position) => (
        <span key={position} className="n-small n-grey">
          {t("chat.replay.approval", { action: approval.action, outcome: approval.status, by: approval.by ? person(approval.by) : "?", at: approval.at ? new Date(approval.at).toLocaleString(dateLocale()) : "?" })}
        </span>))}
    </div>
  );
}
