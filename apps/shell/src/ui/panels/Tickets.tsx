"use client";

import * as React from "react";
import { answerQuestion, cancelRun, decideScheduledJobChange, getActiveRun, listDurableTasks, listProjectStewardReviews, listScheduledJobs, recordProjectStewardDecision, stopProjectTask, type DurableAgentTask, type Project, type ScheduledJob, type ThreadSummary } from "@/lib/api";
import { Button, IconButton, Loading, PanelHead, Ring, Row, Rows, Segment, plainError, useFeedback, useLoad } from "../kit";
import { useSession } from "../shell/SessionContext";
import { useShell, useThreadStates } from "../shell/ShellData";
import type { PanelProps } from "./registry";
import { botsOf, finishedThreads, realThreads, reviewIdea, type Idea } from "./work/crew";
import { ago, count } from "./work/format";
import { Blank, Face, IconFace, SoftLine, SoftLines, nameOf, threadPath, useAsker, useDecide } from "./work/parts";
import { RequestDetail } from "./work/Request";
import { askHint, askTitle, changeText, isQuestion, oldestFirst, quickAnswers, type Ask } from "./work/requests";
import { STEPS, useSetup } from "./work/setup";

const OPEN_TASK = new Set(["queued", "processing", "awaiting_approval"]);
type Tab = "you" | "working" | "done";
type Job = { task: DurableAgentTask; bot: Project };

/** Background work of the bots used last (one request each). One bot that cannot be read does not hide the others. */
async function tasksOf(bots: Project[], read: (bot: Project) => ReturnType<typeof listDurableTasks>): Promise<Job[]> {
  const lists = await Promise.allSettled(bots.map(async (bot) => (await read(bot)).tasks.map((task) => ({ task, bot }))));
  return lists.flatMap((list) => list.status === "fulfilled" ? list.value : []);
}

/** Suggestions the person closed stay closed in this browser. */
function useClosed(spaceId: string): [ReadonlySet<string>, (id: string, closed: boolean) => void] {
  const key = `naelao:closed-ideas:${spaceId}`;
  const [closed, setClosed] = React.useState<ReadonlySet<string>>(new Set());
  React.useEffect(() => { try { const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "[]"); setClosed(new Set(Array.isArray(saved) ? saved.map(String) : [])); } catch { setClosed(new Set()); } }, [key]);
  return [closed, (id, close) => setClosed((now) => {
    const next = new Set(now);
    if (close) next.add(id); else next.delete(id);
    try { localStorage.setItem(key, JSON.stringify([...next].slice(-200))); } catch { /* Private window: it holds until reload. */ }
    return next;
  })];
}

export default function Tickets({ spaceId, session, small }: PanelProps) {
  const { approvals, reloadApprovals, bots, spaceBot, botById, threads, threadsReady, liveRuns, go, firstName } = useShell();
  const { ask, draft, showChat } = useSession();
  const { say } = useFeedback();
  const asker = useAsker();
  const decide = useDecide();
  const setup = useSetup();
  const [tab, setTab] = React.useState<Tab>("you");
  const [open, setOpen] = React.useState<string | null>(null);
  const [more, setMore] = React.useState(false);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [closed, close] = useClosed(spaceId);

  const everyone = React.useMemo(() => (spaceBot ? [spaceBot, ...bots] : bots).filter((bot) => bot.status !== "archived"), [spaceBot, bots]);
  const ids = everyone.map((bot) => bot.id).join(",");
  const jobs = useLoad(() => tasksOf(everyone.slice(0, 12), (bot) => listDurableTasks(spaceId, session, { projectId: bot.id })), [spaceId, ids]);
  const schedules = useLoad(() => listScheduledJobs(spaceId, session, { projectId: null, visibleProjects: true }), [spaceId]);
  const reviews = useLoad(() => listProjectStewardReviews(spaceId, session), [spaceId]);
  const { reload: reloadJobs } = jobs;
  React.useEffect(() => { const timer = window.setInterval(() => { if (!document.hidden) void reloadJobs(); }, tab === "working" ? 30_000 : 180_000); return () => window.clearInterval(timer); }, [reloadJobs, tab]);

  const recent = React.useMemo(() => realThreads(threads).slice(0, 24), [threads]);
  const stateOf = useThreadStates(recent);
  const isLive = (thread: ThreadSummary) => stateOf(thread) === "running";

  const asks = (approvals as Ask[]).filter((item) => !decide.gone.has(item.id)).sort(oldestFirst);
  const mine = asks.filter((item) => item.space_id === spaceId), elsewhere = asks.length - mine.length;
  const changes = (schedules.data ?? []).filter((job) => job.pending_change?.can_decide);
  const broken = recent.filter((thread) => stateOf(thread) === "failed" && !closed.has(`stopped:${thread.id}:${thread.updated_at}`));
  const needs = mine.length + changes.length + broken.length;

  const ideas: Array<Idea & { step?: keyof typeof STEPS }> = [
    ...(reviews.data ?? []).filter((review) => !review.decision).sort((a, b) => b.priority - a.priority).map(reviewIdea),
    ...(setup ?? []).filter((step) => !step.done).map((step) => ({ id: `setup:${step.id}`, step: step.id, title: STEPS[step.id].title, why: STEPS[step.id].why, ask: `Help me with this: ${STEPS[step.id].title.toLowerCase()}. ` })),
  ].filter((idea) => !closed.has(idea.id));

  const tasks = (jobs.data ?? []).filter(({ task }) => OPEN_TASK.has(task.status));
  const live = recent.filter(isLive);
  const background = tasks.filter(({ task }) => !live.some((thread) => thread.session_id === task.session_id));
  // The open chat tells this at once, before the server is asked again.
  const typing = everyone.filter((bot) => liveRuns[bot.id]?.running && !live.some((thread) => botsOf(thread).includes(bot.id)));
  const working = live.length + background.length + typing.length;
  const settled = new Set([...live, ...recent.filter((thread) => ["you", "failed"].includes(stateOf(thread)))].map((thread) => thread.id));
  const done = finishedThreads(threads).items.filter((thread) => !settled.has(thread.id));

  const act = async (id: string, work: () => Promise<unknown>, after?: string) => {
    setBusy(id);
    try { await work(); if (after) say(after); } catch (cause) { say(plainError(cause)); } finally { setBusy(null); }
  };
  const openThread = (thread: ThreadSummary) => go(threadPath(thread, spaceBot?.id));
  const answerChange = (job: ScheduledJob, yes: boolean) => act(job.id, async () => { await decideScheduledJobChange(spaceId, job, job.pending_change!.revision_id, yes ? "approve" : "reject", session); await schedules.reload(); }, yes ? "Schedule changed." : "The schedule stays as it was.");
  const closeIdea = (idea: Idea) => {
    const review = reviews.data?.find((item) => reviewIdea(item).id === idea.id);
    close(idea.id, true);
    if (review) void recordProjectStewardDecision(spaceId, session, { projectId: review.project_id, reviewKey: review.review_key, recommendation: review.recommendation, action: "dismiss" }).catch(() => {});
    say("Closed. I won't suggest it again.", () => close(idea.id, false));
  };
  const doIdea = (idea: (typeof ideas)[number]) => {
    if (idea.step) { go(STEPS[idea.step].go); return; }
    const review = reviews.data?.find((item) => reviewIdea(item).id === idea.id);
    if (review) void recordProjectStewardDecision(spaceId, session, { projectId: review.project_id, reviewKey: review.review_key, recommendation: review.recommendation, action: "acknowledge" }).catch(() => {});
    close(idea.id, true); ask(idea.ask); showChat();
  };
  const stop = (thread: ThreadSummary) => act(thread.id, async () => {
    const run = await getActiveRun(spaceId, thread.session_id!, session);
    if (!run.active || !run.run_id) { say("It had already finished."); return; }
    await cancelRun(spaceId, thread.session_id!, run.run_id, session);
    say("Stopping. It ends after the step it is on.");
  });

  const tabs = <Segment label="Which tickets" value={tab} onChange={setTab} options={[{ value: "you", label: "For you" }, { value: "working", label: working ? `Working ${working}` : "Working" }, { value: "done", label: "Done" }]} />;

  if (small) return (
    <><PanelHead title={needs ? `${count(needs, "ticket needs", "tickets need")} you` : "Tickets"} />
      <SoftLines>
        {mine.slice(0, 4).map((item) => <SoftLine key={item.id} end={asker(item).name} onOpen={() => go("tickets")}>{askTitle(item)}</SoftLine>)}
        {live.slice(0, Math.max(0, 4 - mine.length)).map((thread) => <SoftLine key={thread.id} end="Working" onOpen={() => openThread(thread)}>{thread.title ?? "Untitled session"}</SoftLine>)}
        {!mine.length && !live.length ? <span className="n-grey">Nothing needs you.</span> : null}
      </SoftLines></>
  );

  return (
    <>
      <PanelHead title="Tickets">{tabs}</PanelHead>
      {tab === "you" && <>
        {needs > 0 && <Rows label="Needs you">
          {mine.map((item) => {
            const who = asker(item), quick = quickAnswers(item), question = isQuestion(item), shown = open === item.id;
            return (
              <div key={item.id}>
                <Row lead={<Face bot={who.bot} name={who.name} />} title={who.place || who.name} sub={[askTitle(item), askHint(item)].filter(Boolean).join(" · ")} onOpen={() => setOpen(shown ? null : item.id)}>
                  {shown ? <Button onClick={() => setOpen(null)}>Close</Button>
                    : !question ? <><Button tone="dark" busy={decide.busy === item.id} onClick={() => void decide.decide(item, "yes")}>Approve</Button><Button disabled={decide.busy === item.id} onClick={() => void decide.decide(item, "no")}>Skip</Button></>
                      : quick.length ? quick.map((option, index) => <Button key={option} tone={index ? "quiet" : "dark"} disabled={busy === item.id} onClick={() => void act(item.id, async () => { await answerQuestion(spaceId, item.id, option, session); decide.settle(item.id); }, `Told ${who.name}: ${option}`)}>{option}</Button>)
                        : <Button tone="dark" onClick={() => setOpen(item.id)}>Answer</Button>}
                </Row>
                {shown ? <div style={{ padding: "2px 0 18px 40px" }}><RequestDetail plain item={item} decide={decide} /></div> : null}
              </div>);
          })}
          {changes.map((job) => { const bot = botById(job.project_id); return (
            <Row key={job.id} lead={<Face bot={bot} name={job.name} />} title={job.name} sub={changeText(job)}>
              <Button tone="dark" busy={busy === job.id} onClick={() => void answerChange(job, true)}>Change it</Button><Button disabled={busy === job.id} onClick={() => void answerChange(job, false)}>Keep it</Button>
            </Row>); })}
          {broken.map((thread) => <Row key={thread.id} lead={<Face bot={botById(thread.project_id)} name={thread.title ?? undefined} />} title={thread.title ?? "Untitled session"} sub={`Stopped before it was finished, ${ago(thread.updated_at)}`} onOpen={() => openThread(thread)}>
            <Button tone="line" onClick={() => openThread(thread)}>See why</Button><IconButton icon="close" label={`Close ${thread.title ?? "this"}`} onClick={() => { const id = `stopped:${thread.id}:${thread.updated_at}`; close(id, true); say("Closed.", () => close(id, false)); }} />
          </Row>)}
        </Rows>}
        {elsewhere > 0 && <div style={{ marginTop: needs ? 0 : 14 }}><Row lead={<IconFace icon="spaces" />} title={`${count(elsewhere, "more waits", "more wait")} in your other Spaces`}><Button tone="line" onClick={() => go("approvals")}>See them</Button></Row></div>}
        {ideas.length > 0 && <Rows label="Suggested">
          {(more ? ideas : ideas.slice(0, 4)).map((idea) => (
            <Row key={idea.id} lead={idea.botId ? <Face bot={botById(idea.botId)} name={idea.title} /> : <IconFace icon="spark" />} title={idea.title} sub={idea.why}>
              <Button tone="line" onClick={() => doIdea(idea)}>{idea.step ? STEPS[idea.step].button : "Do it"}</Button>
              <Button onClick={() => { draft(idea.ask); showChat(); }}>Talk first</Button>
              <IconButton icon="close" label={`Close the suggestion: ${idea.title}`} onClick={() => closeIdea(idea)} />
            </Row>))}
          {ideas.length > 4 && !more ? <div style={{ padding: "8px 0" }}><Button size="small" className="n-grey" onClick={() => setMore(true)}>{ideas.length - 4} more</Button></div> : null}
        </Rows>}
        {needs + elsewhere + ideas.length === 0 && (setup === null || !threadsReady ? <div style={{ marginTop: 18 }}><Loading /></div>
          : <Blank title={firstName === "there" ? "Nothing needs you" : `Nothing needs you, ${firstName}`} action={<Button tone="dark" onClick={() => { draft("I have an idea: "); showChat(); }}>Tell an idea</Button>}>When a bot needs a yes, an answer or a hand, it shows up here.</Blank>)}
      </>}

      {tab === "working" && (working ? <Rows label={null}>
        {live.map((thread) => { const bot = botById(thread.project_id), step = liveRuns[thread.project_id ?? ""]?.steps.slice(-1)[0]; return (
          <Row key={thread.id} lead={<Ring state="running" size={20} />} title={thread.title ?? "Untitled session"} sub={[bot ? nameOf(bot) : "", step ?? `started ${ago(thread.updated_at)}`].filter(Boolean).join(" · ")} onOpen={() => openThread(thread)}>
            <Button disabled={busy === thread.id} onClick={() => void stop(thread)}>Stop</Button></Row>); })}
        {typing.map((bot) => <Row key={bot.id} lead={<Ring state="running" size={20} />} title={nameOf(bot)} sub={liveRuns[bot.id]?.steps.slice(-1)[0] ?? "Working on your message"} onOpen={() => go(bot.id === spaceBot?.id ? "tickets" : `bots/${bot.id}`)} />)}
        {background.map(({ task, bot }) => { const thread = threads.find((entry) => entry.session_id === task.session_id), waits = task.status === "awaiting_approval"; return (
          <Row key={task.task_id} lead={<Ring state={task.status === "processing" ? "running" : "waiting"} size={20} />} title={thread?.title ?? "Background work"} sub={`${nameOf(bot)} · ${waits ? "waiting for your answer" : task.status === "queued" ? "starts soon" : `started ${ago(task.created_at)}`}`} onOpen={thread ? () => openThread(thread) : undefined}>
            {waits ? <Button tone="line" onClick={() => setTab("you")}>Answer</Button> : null}
            <Button disabled={busy === task.task_id} onClick={() => void act(task.task_id, async () => { const result = await stopProjectTask(spaceId, bot.id, task.task_id, session); await jobs.reload(); reloadApprovals(); say(result.outcome === "stopped" ? "Stopped." : result.outcome === "already_terminal" ? "It had already finished." : "Asked it to stop. Check back in a minute."); })}>Stop</Button></Row>); })}
      </Rows> : jobs.loading && !jobs.data ? <div style={{ marginTop: 18 }}><Loading /></div>
        : <Blank title="Nobody is working right now" action={<Button tone="dark" onClick={() => go("new")}>Start something</Button>}>Everything a bot is busy with shows up here, and you can stop it.</Blank>)}

      {tab === "done" && (done.length ? <><Rows label={null}>
        {done.slice(0, more ? 100 : 12).map((thread) => { const who = botsOf(thread).map(botById).filter((bot): bot is Project => Boolean(bot)).map(nameOf); return (
          <Row key={thread.id} lead={<Ring state="done" size={20} />} title={thread.title ?? "Untitled session"} sub={[who.join(", "), ago(thread.updated_at)].filter(Boolean).join(" · ")} onOpen={() => openThread(thread)} />); })}
      </Rows>{done.length > 12 ? <div className="n-line" style={{ marginTop: 10 }}>{more ? null : <Button tone="line" onClick={() => setMore(true)}>Show more</Button>}<Button onClick={() => go("sessions")}>All sessions</Button></div> : null}</>
        : !threadsReady ? <div style={{ marginTop: 18 }}><Loading /></div> : <Blank title="Nothing finished yet" action={<Button tone="dark" onClick={() => go("new")}>Start something</Button>}>Work that is done lands here, newest first.</Blank>)}
    </>
  );
}
