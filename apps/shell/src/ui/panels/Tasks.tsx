"use client";

import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { cancelRun, listDurableTasks, stopProjectTask, type DurableAgentTask } from "@/lib/api";
import { FileCard, RequestCard } from "../chat/cards";
import { Button, Empty, Failed, Loading, More, Note, PanelHead, Ring, Row, Rows, Segment, useFeedback, useLoad } from "../kit";
import { useEngine, useSession } from "../shell/SessionContext";
import { useShell } from "../shell/ShellData";
import { canStop, isActive, mergeTasks, shortTime, skillName, taskCalls, taskFiles, taskOutcome, taskRequests, teamwork, workState } from "./bots/logic";
import { useAct, useRights } from "./bots/parts";
import type { PanelProps } from "./registry";

type Show = "all" | "open" | "done";

/** What the bot is doing now, step by step, and the longer work it keeps going in the background. */
export default function Tasks({ spaceId, session, bot, project, small }: PanelProps) {
  const engine = useEngine();
  const { openPanel, draft } = useSession();
  const { reloadApprovals } = useShell();
  const { say } = useFeedback();
  const { edit } = useRights(bot);
  const { busy, error: failed, act } = useAct();
  const [show, setShow] = React.useState<Show>("all");
  const [openId, setOpenId] = React.useState<string | null>(null);
  const chat = engine.chatSessionId, own = bot && bot.role !== "space" && !project ? bot : undefined;
  const scope = own ? { projectId: own.id } : chat ? { sessionId: chat } : null;
  const key = own?.id ?? chat;
  const { data, error, reload, setData } = useLoad(async () => {
    if (!scope) return { tasks: [], next: null };
    const page = await listDurableTasks(spaceId, session, scope);
    return { tasks: page.tasks, next: page.has_more ? page.next_cursor : null };
  }, [spaceId, key]);
  const tasks = data?.tasks ?? [];
  const active = engine.isLoading || tasks.some((task) => isActive(task.status));
  React.useEffect(() => {
    if (!active || !scope) return;
    const timer = setInterval(() => void listDurableTasks(spaceId, session, scope).then((page) => setData((now) => ({ tasks: mergeTasks(now?.tasks ?? [], page.tasks), next: now ? now.next : page.next_cursor }))).catch(() => { /* the next turn tries again */ }), 5000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key stands for scope
  }, [active, spaceId, key]);

  const steps = engine.planSteps, done = steps.filter((step) => step.state === "done").length;
  const plan = steps.length > 0 && <Rows label={`Now, ${done} of ${steps.length} done`}>{(small ? steps.slice(Math.max(0, done - 1), done + 3) : steps).map((step, index) => <Row key={`${index}:${step.label}`} lead={<Ring state={step.state === "done" ? "done" : step.state === "now" ? "running" : "waiting"} />} title={step.state === "next" ? <span className="n-grey">{step.label}</span> : step.label} />)}</Rows>;
  const shown = tasks.filter((task) => show === "all" || (show === "open") === isActive(task.status));
  const stop = (task: DurableAgentTask) => void act(task.task_id, async () => {
    if (task.session_id === chat) await cancelRun(spaceId, task.session_id, task.task_id, session);
    else {
      const receipt = await stopProjectTask(spaceId, task.project_id ?? own!.id, task.task_id, session);
      if (receipt.outcome !== "stopped") say(receipt.outcome === "already_terminal" ? t("t.alreadyFinished") : t("t.stillRunning"));
    }
    await reload();
  });
  const mayStop = (task: DurableAgentTask) => (isActive(task.status) || canStop(task.status)) && (task.session_id === chat || (edit && Boolean(task.project_id ?? own)));
  const row = (task: DurableAgentTask) => {
    const state = workState(task.status), open = openId === task.task_id, outcome = taskOutcome(task);
    return (
      <React.Fragment key={task.task_id}>
        <Row lead={<Ring state={state.ring} />} title={(outcome.split("\n")[0]?.replace(/[#*_`]/g, "").trim().slice(0, 90)) || (isActive(task.status) ? "Working on it" : "Background work")} sub={[state.label, shortTime(task.created_at), task.session_id === chat ? "this chat" : ""].filter(Boolean).join(", ")} {...(small ? {} : { onOpen: () => setOpenId(open ? null : task.task_id) })}>
          {!small && mayStop(task) && <Button tone="line" busy={busy === task.task_id} onClick={() => stop(task)}>Stop</Button>}
        </Row>
        {open && <Detail task={task} spaceId={spaceId} session={session} who={own?.name ?? "Space bot"} onDone={() => { reloadApprovals(); void reload(); }} />}
      </React.Fragment>
    );
  };
  const nothing = !steps.length && !tasks.length;
  const empty = <Empty title="Nothing on the list"><span>When a job takes several steps, you can follow each one here.</span>{!small && <Button tone="line" onClick={() => draft("Make a plan for ")}>Give it a job</Button>}</Empty>;
  const body = error && !data ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading /> : null;
  if (small) return <><PanelHead title="Tasks" />{plan}{body ?? (nothing ? empty : !plan && <Rows>{tasks.slice(0, 4).map(row)}</Rows>)}</>;
  return (
    <div className="n-stack">
      <PanelHead title="Tasks">{tasks.length > 0 && <Segment label="Which tasks" value={show} options={[{ value: "all", label: "All" }, { value: "open", label: "Open" }, { value: "done", label: "Finished" }]} onChange={setShow} />}</PanelHead>
      {plan}
      {body ?? (nothing ? empty : tasks.length > 0 && (shown.length ? <Rows label="In the background">{shown.map(row)}</Rows> : <Empty title={show === "open" ? "Nothing open" : "Nothing finished yet"} />))}
      {data?.next && scope && <span><Button tone="line" busy={busy === "more"} onClick={() => void act("more", async () => { const page = await listDurableTasks(spaceId, session, scope, data.next!); setData((now) => ({ tasks: mergeTasks(now?.tasks ?? [], page.tasks), next: page.has_more ? page.next_cursor : null })); })}>Show more</Button></span>}
      {failed && <Note tone="bad">{failed}</Note>}
      <Rows><Row title="Helpers" sub="Parts of the work it handed to others" onOpen={() => openPanel("helpers")} /></Rows>
    </div>
  );
}

function Detail({ task, spaceId, session, who, onDone }: { task: DurableAgentTask; spaceId: string; session: PanelProps["session"]; who: string; onDone: () => void }) {
  const calls = taskCalls(task), files = taskFiles(task), team = teamwork(task), outcome = taskOutcome(task), stopped = task.latest_control_receipt;
  const seconds = Math.round((task.elapsed_ms ?? 0) / 1000);
  return (
    <div className="n-stack" style={{ padding: "4px 0 14px 32px", gap: 10 }}>
      {(outcome.length > 90 || outcome.includes("\n")) && <p style={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{outcome}</p>}
      {seconds > 0 && <span className="n-small n-grey">Took {seconds < 90 ? `${seconds} seconds` : `${Math.round(seconds / 60)} minutes`}, waiting included</span>}
      {team && <span className="n-small n-grey">{team}</span>}
      {!isActive(task.status) || task.status === "awaiting_approval" ? taskRequests(task).map((request) => <RequestCard key={request.approval_id} spaceId={spaceId} session={session} request={request} who={who} onDone={onDone} />) : null}
      {files.map((file) => <FileCard key={file.id} spaceId={spaceId} session={session} artifactId={file.id} name={file.name} type={file.type} />)}
      {stopped && <Note>{stopped.outcome === "stopped" ? "Someone stopped this" : stopped.outcome === "already_terminal" ? "Someone tried to stop this, but it had finished" : "Someone asked to stop this. It is not sure that it did"}, {shortTime(new Date(stopped.requested_at).toISOString())}.</Note>}
      {task.status === "interrupted" && task.recovery && <Note tone="warn">{task.recovery.state === "checkpoint_available" ? "It can pick up from its last saved step. Ask the bot to carry on." : "There is no saved step to pick up from, so it has to start again."}</Note>}
      {calls.length > 0 && <More title={`What it did (${calls.length})`}><Rows>{calls.map((call) => <Row key={call.key} lead={<Ring state={call.ok ? "done" : "failed"} />} title={skillName(call.name)} />)}</Rows></More>}
    </div>
  );
}
