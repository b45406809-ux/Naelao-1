"use client";

import { t } from "@/lib/i18n/screens/panels-b";
import * as React from "react";
import { getSpaceAnalytics, listSessions } from "@/lib/api";
import { actOnSharedSchedule, createSharedSchedule, listSharedSchedules, type SharedProject, type SharedSchedule } from "@/lib/api/shared-projects";
import { Button, Dialog, Empty, Failed, Field, IconButton, Input, Loading, Menu, Note, PanelHead, Row, Rows, Segment, Switch, useLoad } from "../kit";
import { useSession } from "../shell/SessionContext";
import { useShell } from "../shell/ShellData";
import { useAct, useRights } from "./bots/parts";
import { JobForm, JobPage, JobRow, JobSwitch, useJobs } from "./content/Job";
import { whenWords } from "./content/jobs";
import type { PanelProps } from "./registry";
import { ago, cap, whenNext } from "./work/format";
import { SoftLine, SoftLines, Sub } from "./work/parts";

export default function Schedules(props: PanelProps) {
  return props.project ? <ProjectSchedules {...props} project={props.project} /> : <BotSchedules {...props} />;
}

function BotSchedules({ spaceId, session, bot, small, rest }: PanelProps) {
  const own = bot && bot.role !== "space" ? bot : undefined;
  const { openPanel } = useSession();
  const { admin, edit } = useRights(own);
  const jobs = useJobs(spaceId, session, own);
  const { data, error, reload } = jobs;
  const [openId, setOpenId] = React.useState<string | null>(rest[0] ?? null);
  const [editing, setEditing] = React.useState(false);
  const [planning, setPlanning] = React.useState(false);
  const job = data?.find((item) => item.id === openId);
  const next = (data ?? []).filter((item) => item.enabled && item.next_run_at).sort((a, b) => a.next_run_at! - b.next_run_at!);
  if (small) return <><PanelHead title={t("panelsB.sch.title")} />{error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading /> : <SoftLines>
    {next.slice(0, 4).map((item) => <SoftLine key={item.id} end={whenNext(item.next_run_at!)} onOpen={() => openPanel("sched")}>{item.name}</SoftLine>)}
    {next.length === 0 && <><span className="n-grey">{t("panelsB.sch.nothing")}</span>{(own ? edit : true) && <Button size="small" tone="line" style={{ alignSelf: "flex-start" }} onClick={() => setPlanning(true)}>{t("panelsB.sch.plan")}</Button>}</>}
  </SoftLines>}
    {planning && <Dialog title={t("panelsB.sch.plan")} onClose={() => setPlanning(false)} wide><JobForm spaceId={spaceId} session={session} own={own} onCancel={() => setPlanning(false)} onSaved={() => { setPlanning(false); void reload(); }} /></Dialog>}</>;
  if (job) return (
    <div className="n-stack">
      <div className="n-line" style={{ flexWrap: "nowrap" }}>
        <IconButton icon="back" label={t("panelsB.sch.all")} onClick={() => { setOpenId(null); setEditing(false); }} />
        <span className="n-row-text" style={{ flex: "1 1 0" }}><strong style={{ overflowWrap: "anywhere" }}>{job.name}</strong><span className="n-row-sub">{cap(whenWords(job.cron_expression))}</span></span>
        <JobSwitch job={job} jobs={jobs} spaceId={spaceId} session={session} />
      </div>
      {editing ? <JobForm key={job.updated_at} spaceId={spaceId} session={session} job={job} own={own} onCancel={() => setEditing(false)} onSaved={() => { setEditing(false); void reload(); }} />
        : <JobPage key={job.id} spaceId={spaceId} session={session} job={job} jobs={jobs} linkTo={`schedules/${job.id}`} onEdit={() => setEditing(true)} onGone={() => setOpenId(null)} />}
    </div>
  );
  return (
    <div className="n-stack">
      <PanelHead title={t("panelsB.sch.title")}>{next[0] ? <span className="n-grey n-small n-push">{t("panelsB.sch.nextOne", { when: whenNext(next[0].next_run_at!) })}</span> : null}</PanelHead>
      {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading rows={4} /> : <>
        {data.length === 0 ? <Empty title={t("panelsB.sch.emptyTitle")}><span>{t("panelsB.sch.sayWhat", { name: own?.name ?? t("panelsB.sch.aBot") })}</span></Empty>
          : <Rows>{data.map((item) => <JobRow key={item.id} job={item} jobs={jobs} spaceId={spaceId} session={session} showBot={!own} onOpen={() => setOpenId(item.id)} />)}</Rows>}
        {(own ? edit : true) && <><Sub title={t("panelsB.sch.add")} /><JobForm key={own?.id ?? "space"} spaceId={spaceId} session={session} own={own} onSaved={() => void reload()} /></>}
      </>}
      {!own && admin && <WakeUps spaceId={spaceId} session={session} />}
    </div>
  );
}

/** The times bots started by themselves: check-ins, app news and planned work. */
function WakeUps({ spaceId, session }: Pick<PanelProps, "spaceId" | "session">) {
  const { go } = useShell();
  const [open, setOpen] = React.useState(false);
  return <details className="n-details" onToggle={(event) => setOpen(event.currentTarget.open)}><summary>{t("panelsB.sch.wakeups")}</summary>{open && <WakeList spaceId={spaceId} session={session} go={go} />}</details>;
}
function WakeList({ spaceId, session, go }: Pick<PanelProps, "spaceId" | "session"> & { go: (path: string) => void }) {
  const { data, error, reload } = useLoad(async () => {
    const [week, list] = await Promise.allSettled([getSpaceAnalytics(spaceId, session, "7d"), listSessions(spaceId, session, 20, "heartbeat")]);
    if (week.status === "rejected" && list.status === "rejected") throw week.reason;
    return { week: week.status === "fulfilled" ? week.value.heartbeats : null, list: list.status === "fulfilled" ? list.value : null };
  }, [spaceId]);
  if (error) return <Failed onRetry={() => void reload()}>{error}</Failed>;
  if (!data) return <Loading rows={2} />;
  const { week, list } = data;
  return (
    <div className="n-stack" style={{ paddingBottom: 12 }}>
      {week && <p className="n-lead">{week.completed_with_work + week.failed === 0 ? t("panelsB.sch.notOnce") : t("panelsB.sch.lastWeek", { count: week.completed_with_work, failed: week.failed })}</p>}
      {week && week.by_trigger.some((item) => item.failed > 0) && <Rows label={t("panelsB.sch.failedBy")}>{week.by_trigger.filter((item) => item.failed > 0).map((item) => <Row key={item.trigger} title={cap(item.trigger.replace(/_/g, " "))}><span className="n-grey n-small">{t("panelsB.sch.failedN", { count: item.failed })}</span></Row>)}</Rows>}
      {list === null ? <Note>{t("panelsB.sch.noLoad")}</Note> : list.length > 0 && <Rows label={t("panelsB.sch.theirSessions")}>{list.map((item) => <Row key={item.id} title={item.title ?? t("panelsB.sch.untitled")} sub={ago(item.updated_at)} onOpen={() => go(`sessions/${item.id}`)} />)}</Rows>}
    </div>
  );
}

const EVERY = [{ value: "60", get label() { return t("panelsB.sch.hourly"); } }, { value: "1440", get label() { return t("panelsB.sch.daily"); } }, { value: "10080", get label() { return t("panelsB.sch.weekly"); } }] as const;
const every = (minutes: number | null) => EVERY.find((item) => Number(item.value) === minutes)?.label ?? (minutes ? t("panelsB.sch.minutes", { minutes }) : t("panelsB.sch.once"));

/** A message one member sends the project's bots at set times, as if they typed it. */
function ProjectSchedules({ spaceId, session, project, small }: PanelProps & { project: SharedProject }) {
  const { botById } = useShell();
  const { openPanel } = useSession();
  const { busy, error: failed, act } = useAct();
  const { data, error, reload } = useLoad(async () => (await listSharedSchedules(spaceId, session, project.id)).data, [spaceId, project.id]);
  const [text, setText] = React.useState("");
  const [planning, setPlanning] = React.useState(false);
  const [often, setOften] = React.useState<(typeof EVERY)[number]["value"]>("1440");
  const run = (row: SharedSchedule, action: "pause" | "resume" | "delete", done: string, botId?: string) => void act(row.id, async () => { await actOnSharedSchedule(spaceId, session, project.id, row.id, action, botId); await reload(); }, done);
  const line = (row: SharedSchedule) => [every(row.every_minutes), row.status === "done" ? t("panelsB.sch.finished") : row.status === "paused" ? row.reason && row.reason !== "paused_by_person" ? t("panelsB.sch.pausedWhy", { reason: row.reason.replace(/_/g, " ") }) : t("panelsB.sch.paused") : row.next_at ? t("panelsB.sch.next", { when: whenNext(row.next_at) }) : ""].filter(Boolean).join(", ");
  const mayAdd = Boolean(project.thread_id) && project.status === "active";
  const form = <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void act("add", async () => { await createSharedSchedule(spaceId, session, project.id, { text: text.trim(), every_minutes: Number(often), thread_id: project.thread_id! }); setText(""); setPlanning(false); await reload(); }, t("panelsB.sch.added")); }}>
    <Field label={t("panelsB.sch.whatDo")}><Input value={text} maxLength={4000} placeholder={t("panelsB.sch.example")} onChange={(event) => setText(event.target.value)} /></Field>
    <div className="n-line"><Segment label={t("panelsB.sch.often")} value={often} options={EVERY} onChange={setOften} /><Button className="n-push" type="submit" tone="dark" busy={busy === "add"} disabled={!text.trim()}>{t("panelsB.sch.addBtn")}</Button></div>
  </form>;
  if (small) return <><PanelHead title={t("panelsB.sch.title")} />{error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading /> : <div className="n-stack">
    {data.length === 0 ? <p className="n-grey n-small">{t("panelsB.sch.nothing")}</p> : <Rows>{data.slice(0, 4).map((row) => <Row key={row.id} title={row.text} sub={line(row)} onOpen={() => openPanel("sched")} />)}</Rows>}
    {mayAdd && <Button size="small" tone="line" style={{ alignSelf: "flex-start" }} onClick={() => setPlanning(true)}>{t("panelsB.sch.plan")}</Button>}
  </div>}
    {planning && <Dialog title={t("panelsB.sch.plan")} onClose={() => setPlanning(false)} wide><p className="n-lead">{t("panelsB.sch.lead")}</p>{form}{failed && <Note tone="bad">{failed}</Note>}</Dialog>}</>;
  const bots = (project.bot_ids ?? []).map((id) => botById(id)).filter((one) => one !== undefined);
  return (
    <div className="n-stack">
      <PanelHead title={t("panelsB.sch.title")} lead={t("panelsB.sch.lead")} />
      {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading /> : data.length === 0 ? <Empty title={t("panelsB.sch.emptyTitle")} />
        : <Rows>{data.map((row) => { const mine = row.created_by === session.endUserId; return (
          <Row key={row.id} title={row.text} sub={line(row)}>
            {row.status !== "done" && (row.status === "active" || mine) && <Switch label={row.text} on={row.status === "active"} disabled={busy === row.id} onChange={(on) => run(row, on ? "resume" : "pause", on ? t("panelsB.sch.onAgain") : t("panelsB.sch.pausedDone"))} />}
            <Menu label={t("panelsB.sch.moreFor", { name: row.text })} items={[
              ...(row.status === "paused" && mine ? bots.filter((one) => one.id !== row.bot_id).map((one) => ({ label: t("panelsB.sch.goOnWith", { name: one.name }), icon: "bot" as const, onSelect: () => run(row, "resume", t("panelsB.sch.takesOn", { name: one.name }), one.id) })) : []),
              { label: t("panelsB.sch.remove"), icon: "trash", bad: true, onSelect: () => run(row, "delete", t("panelsB.sch.removed")) },
            ]} />
          </Row>); })}</Rows>}
      {failed && <Note tone="bad">{failed}</Note>}
      {mayAdd && form}
    </div>
  );
}
