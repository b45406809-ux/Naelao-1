"use client";

import { dateLocale } from "@/lib/i18n/translator";
import * as React from "react";
import {
  getMessages, getSubAgentUsage, listConversationGoalActivity, listSubAgents, listSubthreads, steerSubAgent, stopSubAgent, type GoalActivity, type SubAgentSummary, type SubAgentUsageSummary, type ThreadSummary,
} from "@/lib/api";
import { Markdown } from "../chat/Markdown";
import { Button, Dialog, Empty, Failed, Input, Loading, More, Note, PanelHead, Ring, Row, Rows, Segment, useLoad } from "../kit";
import { useEngine } from "../shell/SessionContext";
import { HelperTeam } from "./bots/HelperTeam";
import { canStop, resultText, shortTime, workState, workTrees, type WorkNode, type WorkTree } from "./bots/logic";
import { useAct, type Scope } from "./bots/parts";
import type { PanelProps } from "./registry";
import { t } from "@/lib/i18n/screens/panels-a";

export default function Helpers({ spaceId, session, bot, thread, small }: PanelProps) {
  const [tab, setTab] = React.useState<"now" | "team">("now");
  const only = bot && bot.role !== "space" ? bot.allowed_agent_ids : null;
  return (
    <div className="n-stack">
      <PanelHead title={t("panelsA.helpers.title")}>{!small && <Segment label={t("panelsA.show")} value={tab} options={[{ value: "now", label: t("panelsA.helpers.atWork") }, { value: "team", label: t("panelsA.helpers.yours") }]} onChange={setTab} />}</PanelHead>
      {tab === "team" && !small ? <HelperTeam spaceId={spaceId} session={session} only={only} botId={bot && bot.role !== "space" ? bot.id : undefined} />
        : <AtWork spaceId={spaceId} session={session} projectId={bot?.id} thread={thread} small={small} onTeam={() => setTab("team")} />}
    </div>
  );
}

interface Work { helpers: SubAgentSummary[]; goals: GoalActivity[]; talks: ThreadSummary[]; usage: SubAgentUsageSummary["workers"] }

function AtWork({ spaceId, session, projectId, thread, small, onTeam }: Scope & { projectId?: string | undefined; thread?: ThreadSummary | undefined; small: boolean; onTeam: () => void }) {
  const engine = useEngine();
  const sessionId = engine.chatSessionId, agentId = engine.agents.selected;
  const [open, setOpen] = React.useState<string | null>(null);
  const [talk, setTalk] = React.useState<ThreadSummary | null>(null);
  const { data, error, reload } = useLoad(async (): Promise<Work> => {
    if (!sessionId) return { helpers: [], goals: [], talks: [], usage: [] };
    const scope = { sessionId, ...(agentId ? { agentId } : {}) };
    // An empty run id lists everyone who helped in this session, not only the last answer.
    const [helpers, goals, talks] = await Promise.all([listSubAgents(spaceId, session, "", scope), listConversationGoalActivity(spaceId, session, scope).catch(() => []), thread ? listSubthreads(spaceId, thread.id, session).catch(() => []) : []]);
    const usage = helpers.length ? await getSubAgentUsage(spaceId, projectId, helpers.map((one) => one.id), session).then((sum) => sum.workers).catch(() => []) : [];
    return { helpers, goals, talks, usage };
  }, [spaceId, sessionId, agentId, thread?.id]);
  const active = engine.isLoading || Boolean(data?.helpers.some((one) => canStop(one.status)));
  React.useEffect(() => { if (!active) return; const timer = window.setInterval(() => void reload(), 3000); return () => window.clearInterval(timer); }, [active, reload]);
  React.useEffect(() => { if (!engine.isLoading) void reload(); }, [engine.isLoading, reload]);
  if (error && !data) return <Failed onRetry={() => void reload()}>{error}</Failed>;
  if (!data) return <Loading />;
  if (data.helpers.length + data.goals.length + data.talks.length === 0) return <Empty title={t("panelsA.helpers.noneTitle")}><span>{t("panelsA.helpers.none")}</span>{!small && <Button tone="line" onClick={onTeam}>{t("panelsA.helpers.see")}</Button>}</Empty>;
  const picked = data.helpers.find((one) => one.id === open);
  return (
    <div>
      {workTrees(data.helpers, data.goals).slice(0, small ? 1 : 5).map((tree) => <Tree key={tree.runId} tree={tree} onOpen={setOpen} />)}
      {!small && data.talks.length > 0 && <Rows label={t("panelsA.helpers.advice")}>{data.talks.map((one) => <Row key={one.id} title={one.title ?? t("panelsA.helpers.question")} sub={shortTime(one.updated_at)} onOpen={() => setTalk(one)} />)}</Rows>}
      {!small && data.goals.map((goal) => <More key={goal.id} title={t("panelsA.helpers.split", { count: goal.tasks.length })}><Goal goal={goal} /></More>)}
      {picked && <HelperDialog spaceId={spaceId} session={session} helper={picked} scope={{ sessionId, ...(agentId ? { agentId } : {}) }} used={data.usage.find((one) => one.worker_id === picked.id)?.cost_credits} onClose={() => setOpen(null)} reload={reload} />}
      {talk && <TalkDialog spaceId={spaceId} session={session} thread={talk} onClose={() => setTalk(null)} />}
    </div>
  );
}

/** One request drawn as a tree: the planner on top, its workers under it, theirs under them. */
export function Tree({ tree, onOpen }: { tree: WorkTree; onOpen: (id: string) => void }) {
  const state = workState(tree.status), name = t("panelsA.helpers.planner");
  const box = React.useRef<HTMLDivElement>(null);
  // A wide tree starts with the planner in view.
  React.useEffect(() => { const el = box.current; if (el) el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2 * (getComputedStyle(el).direction === "rtl" ? -1 : 1); }, []);
  return (
    <div ref={box} className="n-tree" role="group" aria-label={name}>
      <ul>
        <li>
          <div className={`n-node ${state.ring}`}><span className="n-node-top"><Ring state={state.ring} /><strong>{name}</strong></span><small>{state.label}</small></div>
          {tree.nodes.length > 0 && <Branch nodes={tree.nodes} onOpen={onOpen} />}
        </li>
      </ul>
    </div>
  );
}

function Branch({ nodes, onOpen }: { nodes: WorkNode[]; onOpen: (id: string) => void }) {
  return (
    <ul>
      {nodes.map((node) => { const state = workState(node.status), helper = node.helper; const inside = <>
        <span className="n-node-top"><Ring state={state.ring} /><strong>{node.title}</strong></span>
        <small>{[node.note || state.label, node.after.length ? t("panelsA.helpers.after", { list: node.after.join(", ") }) : ""].filter(Boolean).join(" · ")}</small>
      </>; return (
        <li key={node.id}>
          {helper ? <button type="button" className={`n-node ${state.ring}`} title={node.title} onClick={() => onOpen(helper.id)}>{inside}</button> : <div className={`n-node ${state.ring}`} title={node.title}>{inside}</div>}
          {node.children.length > 0 && <Branch nodes={node.children} onOpen={onOpen} />}
        </li>
      ); })}
    </ul>
  );
}

function Goal({ goal }: { goal: GoalActivity }) {
  const title = (id: string) => goal.tasks.find((task) => task.id === id)?.title ?? t("panelsA.helpers.another");
  return (
    <>
      <Rows>{goal.tasks.map((task) => { const state = workState(task.status); return <Row key={task.id} lead={<Ring state={state.ring} />} title={task.title} sub={[state.label, task.dependencies.length ? t("panelsA.helpers.after", { list: task.dependencies.map(title).join(", ") }) : "", goal.fixers[task.id] ? t("panelsA.helpers.fixing") : ""].filter(Boolean).join(" · ")} />; })}</Rows>
      {goal.escalations.length > 0 && <Rows label={t("panelsA.helpers.stuck")}>{goal.escalations.map((item) => <Row key={item.taskId} title={title(item.taskId)} sub={item.reason} />)}</Rows>}
      {goal.messages.length > 0 && <Rows label={t("panelsA.helpers.told")}>{goal.messages.slice(-50).map((message) => <Row key={`${message.sender}:${message.id}`} title={message.text} />)}</Rows>}
    </>
  );
}

function HelperDialog({ spaceId, session, helper, scope, used, onClose, reload }: Scope & { helper: SubAgentSummary; scope: { sessionId: string | null; agentId?: string }; used?: number | undefined; onClose: () => void; reload: () => Promise<void> }) {
  const [text, setText] = React.useState("");
  const { busy, error, act } = useAct();
  const state = workState(helper.status), result = resultText(helper.result);
  return (
    <Dialog wide title={helper.goal} onClose={onClose}>
      <span className="n-status"><Ring state={state.ring} />{used ? t("panelsA.helpers.used", { state: state.label, credits: used.toLocaleString(dateLocale()) }) : state.label}</span>
      {helper.progress_note && canStop(helper.status) && <p className="n-lead">{helper.progress_note}</p>}
      {helper.error && <Note tone="bad">{helper.error}</Note>}
      {result && <Markdown text={result} />}
      {helper.status === "running" && <form className="n-line" style={{ flexWrap: "nowrap" }} onSubmit={(event) => { event.preventDefault(); if (text.trim()) void act("tell", async () => { await steerSubAgent(spaceId, session, helper.id, text.trim(), scope); setText(""); }, t("panelsA.helpers.toldThem")); }}>
        <Input value={text} maxLength={2000} placeholder={t("panelsA.helpers.tell")} aria-label={t("panelsA.helpers.tell")} onChange={(event) => setText(event.target.value)} /><Button type="submit" tone="line" busy={busy === "tell"} disabled={!text.trim()}>{t("panelsA.send")}</Button>
      </form>}
      {error && <Note tone="bad">{error}</Note>}
      <div className="n-dialog-end">{canStop(helper.status) && <Button size="big" tone="line" busy={busy === "stop"} onClick={() => void act("stop", async () => { await stopSubAgent(spaceId, session, helper.id, scope); await reload(); onClose(); }, t("panelsA.helpers.stopped"))}>{t("panelsA.helpers.stop")}</Button>}<Button size="big" tone="dark" onClick={onClose}>{t("panelsA.close")}</Button></div>
    </Dialog>
  );
}

function TalkDialog({ spaceId, session, thread, onClose }: Scope & { thread: ThreadSummary; onClose: () => void }) {
  const { data, error, reload } = useLoad(async () => thread.session_id ? await getMessages(spaceId, thread.session_id, session) : [], [spaceId, thread.session_id]);
  return (
    <Dialog wide title={thread.title ?? t("panelsA.helpers.question")} onClose={onClose}>
      {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading /> : data.length === 0 ? <p className="n-lead">{t("panelsA.helpers.nothingSaid")}</p>
        : data.map((message) => <div key={message.id}><strong className="n-small">{message.role === "user" ? t("panelsA.helpers.asked") : t("panelsA.helpers.answered")}</strong><Markdown text={message.content} /></div>)}
    </Dialog>
  );
}
