"use client";

import * as React from "react";
import { getDeepSolve, sendMessage, type DeepSolveNode, type DeepSolveTree } from "@/lib/api";
import { Bar, Button, Failed, Field, Input, Loading, Note, PanelHead, Ring, Row, Rows, useLoad } from "../kit";
import { useEngine } from "../shell/SessionContext";
import { workState } from "./bots/logic";
import { useAct } from "./bots/parts";
import type { PanelProps } from "./registry";
import { t } from "@/lib/i18n/screens/panels-a";

const credits = (micros: number) => Math.round(micros / 1000) / 10;
const OPEN = new Set<DeepSolveNode["state"]>(["waiting", "working", "needs_you"]);
const STATUS = { waiting: "queued", working: "running", needs_you: "awaiting_human_input", done: "done", failed: "failed", stopped: "cancelled" } as const;

/** Parents before their children, each with its children under it. */
function inOrder(nodes: DeepSolveNode[]): DeepSolveNode[] {
  const under = (parent: string | null): DeepSolveNode[] => nodes.filter((node) => node.parentId === parent).flatMap((node) => [node, ...under(node.id)]);
  return under(null);
}

export default function DeepSolve({ spaceId, session }: PanelProps) {
  const sessionId = useEngine().chatSessionId;
  const [task, setTask] = React.useState(""), [budget, setBudget] = React.useState("100"), [fresh, setFresh] = React.useState(false);
  const { busy, error, act } = useAct();
  const { data, error: loadError, reload } = useLoad(async (): Promise<{ tree: DeepSolveTree | null }> =>
    ({ tree: sessionId ? await getDeepSolve(spaceId, sessionId, session) : null }), [spaceId, sessionId]);
  const tree = data?.tree ?? null;
  const running = Boolean(tree && !tree.stopped && tree.nodes.some((node) => node.parentId === null && OPEN.has(node.state)));
  React.useEffect(() => { if (!running) return; const timer = window.setInterval(() => void reload(), 3000); return () => window.clearInterval(timer); }, [running, reload]);
  if (loadError && !data) return <Failed onRetry={() => void reload()}>{loadError}</Failed>;
  if (!data) return <Loading />;
  const amount = Number(budget);
  return (
    <div className="n-stack">
      <PanelHead title="Deep Solve" lead={t("panelsA.deep.lead")}>
        {running && <Button tone="line" busy={busy === "stop"} onClick={() => void act("stop", async () => { await getDeepSolve(spaceId, sessionId!, session, true); await reload(); })}>{t("panelsA.deep.stop")}</Button>}
        {tree && !running && !fresh && <Button tone="line" onClick={() => setFresh(true)}>{t("panelsA.deep.again")}</Button>}
      </PanelHead>
      {!sessionId ? <Note>{t("panelsA.deep.first")}</Note> : (!tree || fresh) && (
        <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void act("start", async () => {
          await sendMessage(spaceId, sessionId, task.trim(), session, { deepSolveBudget: amount });
          setTask(""); setFresh(false); await reload();
        }); }}>
          <Field label={t("panelsA.deep.task")}><Input value={task} maxLength={8000} onChange={(event) => setTask(event.target.value)} /></Field>
          <Field label={t("panelsA.deep.budget")} hint={t("panelsA.deep.plan")}><Input type="number" inputMode="numeric" min={5} step={5} value={budget} onChange={(event) => setBudget(event.target.value)} /></Field>
          <div><Button type="submit" tone="dark" busy={busy === "start"} disabled={!task.trim() || !Number.isInteger(amount) || amount < 5}>{t("panelsA.deep.start")}</Button></div>
        </form>
      )}
      {error && <Note tone="bad">{error}</Note>}
      {tree && !fresh && (
        <>
          <div>
            <p className="n-small n-grey">{t("panelsA.deep.used", { used: credits(tree.usedMicros), budget: credits(tree.budgetMicros) })}</p>
            <Bar value={Math.min(100, Math.round((tree.usedMicros / tree.budgetMicros) * 100))} label={t("panelsA.deep.used", { used: credits(tree.usedMicros), budget: credits(tree.budgetMicros) })} />
          </div>
          <Rows>{inOrder(tree.nodes).map((node) => { const state = workState(STATUS[node.state]); return (
            <div key={node.id} style={{ paddingInlineStart: node.level * 20 }}>
              <Row lead={<Ring state={state.ring} />} title={node.goal} sub={`${state.label} · ${t("panelsA.deep.spent", { used: credits(node.spentMicros), budget: credits(node.allotMicros) })}`} />
            </div>
          ); })}</Rows>
        </>
      )}
    </div>
  );
}
