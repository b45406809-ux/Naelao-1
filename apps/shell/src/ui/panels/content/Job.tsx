"use client";

// One piece of planned work: its form, its page, its runs. Schedules and Workflows both show it.

import { t, dateLocale } from "@/lib/i18n/translator";
import * as React from "react";
import { detectRuntimeAnomaly, isJobOverdue } from "@naelao/events";
import { isWithinScheduledQuietHours } from "@naelao/types";
import {
  createScheduledJob, decideScheduledJobChange, deleteScheduledJob, getScheduledJobNote, saveScheduledJobNote, listScheduledJobRevisions, listScheduledJobRuns, listScheduledJobs, listSessions, reconcileScheduledJobRun, runScheduledJobNow, toggleScheduledJob, updateScheduledJob,
  type Project, type ScheduledJob, type ScheduledJobRevision, type ScheduledJobRun,
} from "@/lib/api";
import { Button, Failed, Field, Input, Loading, Menu, More, Note, Row, Rows, Segment, Select, Switch, TextArea, useFeedback, useLoad } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { threadPath } from "../../shell/session-common";
import { Versions } from "../bots/BotFile";
import { useAct, useRights, type Scope } from "../bots/parts";
import { ago, whenNext } from "../work/format";
import { Face, nameOf } from "../work/parts";
import { DEFAULT_WHEN, cronOf, jobChanges, jobTrouble, nameFrom, parseLimits, rhythms, runLine, runWord, weekdays, whenOf, whenWords, type When } from "./jobs";
import { t as st } from "@/lib/i18n/screens/content";

/** All planned work of the Space, or of one bot. */
export function useJobs(spaceId: string, session: Scope["session"], own: Project | undefined) {
  return useLoad(() => listScheduledJobs(spaceId, session, own ? { projectId: own.id } : { projectId: null, visibleProjects: true }), [spaceId, own?.id]);
}
export type Jobs = ReturnType<typeof useJobs>;
export const isLate = (job: ScheduledJob) => !isWithinScheduledQuietHours({ start: job.quiet_hours_start, end: job.quiet_hours_end, timeZone: job.quiet_hours_timezone }, Date.now())
  && isJobOverdue(Boolean(job.enabled), job.cron_expression, job.last_run_at ? new Date(job.last_run_at).getTime() : null, Date.now());

/** The Space bot's planned work carries no bot at all. */
export function useJobBot() { const { botById, spaceBot } = useShell(); return (job: ScheduledJob) => job.project_id ? botById(job.project_id) : spaceBot ?? undefined; }

export function JobSwitch({ job, jobs, spaceId, session }: Scope & { job: ScheduledJob; jobs: Jobs }) {
  const { say } = useFeedback();
  const bot = useJobBot()(job), { edit } = useRights(bot);
  const [busy, setBusy] = React.useState(false);
  const turn = async (on: boolean) => {
    setBusy(true);
    try { await toggleScheduledJob(spaceId, job.id, session, on); await jobs.reload(); say(on ? t("t.isOn", { name: job.name }) : t("t.isPaused", { name: job.name }), () => void turn(!on)); }
    catch (cause) { say(cause instanceof Error && cause.message ? cause.message : t("t.unchanged")); }
    finally { setBusy(false); }
  };
  if (!edit) return <span className="n-grey n-small">{job.enabled ? st("content.on") : st("content.paused")}</span>;
  return <Switch label={job.name} on={Boolean(job.enabled)} disabled={busy} onChange={(on) => void turn(on)} />;
}

/** Makes planned work, or changes it. `own` fixes the bot; otherwise the person picks one. */
export function JobForm({ spaceId, session, job, own, onSaved, onCancel }: Scope & { job?: ScheduledJob | undefined; own?: Project | undefined; onSaved: (id: string) => void; onCancel?: (() => void) | undefined }) {
  const shell = useShell();
  const { admin } = useRights();
  const { busy, error, setError, act } = useAct();
  const zone = React.useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", []);
  const [goal, setGoal] = React.useState(job?.goal ?? "");
  const [name, setName] = React.useState(job?.name ?? "");
  // The Space bot's own plans are for admins; everyone else starts with a bot of theirs.
  const choices = own ? [] : [...shell.bots.filter((bot) => admin || bot.created_by === session.endUserId || bot.viewer_can_pause), ...(admin && shell.spaceBot ? [shell.spaceBot] : [])];
  const [botId, setBotId] = React.useState(own?.id ?? choices[0]?.id ?? "");
  const [when, setWhen] = React.useState<When>(job ? whenOf(job.cron_expression) : DEFAULT_WHEN);
  const [tz, setTz] = React.useState(job ? job.tz ?? "UTC" : zone);
  const [quiet, setQuiet] = React.useState({ from: job?.quiet_hours_start ?? "", to: job?.quiet_hours_end ?? "", tz: job?.quiet_hours_timezone ?? (job ? "UTC" : zone) });
  const [limits, setLimits] = React.useState({ actions: (job?.approved_actions ?? []).join(", "), credits: String(job?.max_run_credits ?? 0), people: "", anyone: false, perRun: "", perDay: "" });
  const [now, setNow] = React.useState<ScheduledJobRevision["limits"]>(undefined);
  // The saved addresses are never sent back, only how many there are.
  React.useEffect(() => {
    if (!job?.project_id) return;
    let stale = false;
    listScheduledJobRevisions(spaceId, job, session).then((list) => { if (!stale) setNow(list.find((item) => item.state === "active")?.limits); }).catch(() => {});
    return () => { stale = true; };
  }, [spaceId, job, session]);
  const save = () => act("save", async () => {
    if (!cronOf(when)) throw new Error(st("content.job.sayWhen"));
    const body = { name: name.trim() || nameFrom(goal), goal: goal.trim(), cron_expression: cronOf(when), tz: tz.trim() || "UTC", quiet_hours_start: quiet.from, quiet_hours_end: quiet.to, quiet_hours_timezone: quiet.tz.trim() || "UTC", ...parseLimits(limits) };
    if (Boolean(quiet.from) !== Boolean(quiet.to)) throw new Error(st("content.job.quietBoth"));
    const picked = own ?? shell.botById(botId);
    const id = job ? (await updateScheduledJob(spaceId, job.id, session, body), job.id) : (await createScheduledJob(spaceId, session, { ...body, ...(picked && picked.role !== "space" ? { project_id: picked.id } : {}) })).id;
    if (!job) { setGoal(""); setName(""); }
    onSaved(id);
  }, st(job ? "content.saved" : "content.job.addedOn"));
  if (!own && !job && choices.length === 0) return null;
  return (
    <form className="n-stack" onSubmit={(event) => { event.preventDefault(); setError(""); void save(); }}>
      <Field label={st("content.job.what")}>{job ? <TextArea rows={4} value={goal} onChange={(event) => setGoal(event.target.value)} /> : <Input value={goal} maxLength={2000} placeholder={st("content.job.whatPlaceholder")} onChange={(event) => setGoal(event.target.value)} />}</Field>
      {job && <Field label={st("content.name")}><Input value={name} onChange={(event) => setName(event.target.value)} /></Field>}
      {!own && !job && (choices.length > 5 ? <Select aria-label={st("content.whichBot")} value={botId} onChange={(event) => setBotId(event.target.value)}>{choices.map((bot) => <option key={bot.id} value={bot.id}>{nameOf(bot)}</option>)}</Select>
        : <div><Segment label={st("content.whichBot")} value={botId} options={choices.map((bot) => ({ value: bot.id, label: nameOf(bot) }))} onChange={setBotId} /></div>)}
      <div className="n-line">
        <Segment label={st("content.job.howOften")} value={when.rhythm} options={when.rhythm === "custom" ? [...rhythms(), { value: "custom", label: st("content.job.ownTimes") }] : rhythms()} onChange={(rhythm) => setWhen({ ...when, rhythm })} />
        {when.rhythm === "week" && <Select aria-label={st("content.job.day")} style={{ width: "auto" }} value={when.weekday} onChange={(event) => setWhen({ ...when, weekday: Number(event.target.value) })}>{weekdays().map((day, index) => <option key={day} value={index}>{day}</option>)}</Select>}
        {["day", "weekdays", "week"].includes(when.rhythm) && <Input type="time" aria-label={st("content.job.at")} required style={{ width: 120 }} value={when.time} onChange={(event) => setWhen({ ...when, time: event.target.value })} />}
      </div>
      <More title={st("content.job.limitsQuiet")}>
        <Field label={st("content.job.timeZone")}><Input list="n-zones" value={tz} onChange={(event) => setTz(event.target.value)} /></Field>
        <datalist id="n-zones">{Intl.supportedValuesOf("timeZone").map((one) => <option key={one} value={one} />)}</datalist>
        <Field label={st("content.job.exact")} hint={st("content.job.exactHint")}><Input value={cronOf(when)} onChange={(event) => setWhen({ ...when, rhythm: "custom", cron: event.target.value })} /></Field>
        <div className="n-line"><Field label={st("content.job.quietFrom")}><Input type="time" value={quiet.from} onChange={(event) => setQuiet({ ...quiet, from: event.target.value })} /></Field><Field label={st("content.job.until")}><Input type="time" value={quiet.to} onChange={(event) => setQuiet({ ...quiet, to: event.target.value })} /></Field><Field label={st("content.job.inZone")}><Input list="n-zones" value={quiet.tz} onChange={(event) => setQuiet({ ...quiet, tz: event.target.value })} /></Field></div>
        <p className="n-grey n-small">{st("content.job.quietNote")}</p>
        <Field label={st("content.job.mayDo")} hint={st("content.job.mayDoHint")}><Input value={limits.actions} onChange={(event) => setLimits({ ...limits, actions: event.target.value })} /></Field>
        <Field label={st("content.job.maxCredits")} hint={st("content.job.maxCreditsHint")}><Input type="number" min={0} max={1_000_000} value={limits.credits} onChange={(event) => setLimits({ ...limits, credits: event.target.value })} /></Field>
        <Field label={st("content.job.people")} hint={now ? st("content.job.peopleNow", { who: now.recipients ? st("content.job.peopleCount", { count: now.recipients }) : st("content.job.anyone"), perRun: now.max_messages_per_run || st("content.job.anyNumber"), perDay: now.max_messages_per_day || st("content.job.anyNumber") }) : st("content.job.peopleHint")}><TextArea rows={2} value={limits.people} onChange={(event) => setLimits({ ...limits, people: event.target.value })} /></Field>
        {Boolean(now?.recipients) && <label className="n-line"><input type="checkbox" checked={limits.anyone} onChange={(event) => setLimits({ ...limits, anyone: event.target.checked })} />{st("content.job.anyoneAgain")}</label>}
        <div className="n-line"><Field label={st("content.job.messagesPerRun")}><Input type="number" min={0} value={limits.perRun} onChange={(event) => setLimits({ ...limits, perRun: event.target.value })} /></Field><Field label={st("content.job.perDay")}><Input type="number" min={0} value={limits.perDay} onChange={(event) => setLimits({ ...limits, perDay: event.target.value })} /></Field></div>
      </More>
      {error && <Note tone="bad">{error}</Note>}
      <div className="n-line"><Button type="submit" tone="dark" busy={busy === "save"} disabled={!goal.trim()}>{job ? st("content.save") : st("content.add")}</Button>{onCancel && <Button onClick={onCancel}>{st("content.cancel")}</Button>}</div>
    </form>
  );
}

/** Starts it now, then watches for the run to land. */
function useRunNow({ spaceId, session, job, runs, onLanded }: Scope & { job: ScheduledJob; runs: ReturnType<typeof useLoad<ScheduledJobRun[]>>; onLanded: () => void }) {
  const { say } = useFeedback();
  const [state, setState] = React.useState<"idle" | "starting" | "running" | "slow">("idle");
  const [error, setError] = React.useState("");
  // One press is one request: after a lost connection the same id goes out again and cannot start a second run.
  const request = React.useRef<string | null>(null);
  const live = React.useRef({ runs, onLanded });
  live.current = { runs, onLanded };
  React.useEffect(() => {
    if (state !== "running") return;
    const since = Date.now() - 5_000;
    let tries = 0, stopped = false, timer = 0;
    const look = async () => {
      const list = await listScheduledJobRuns(spaceId, job.id, session, 20).catch(() => null);
      if (stopped) return;
      if (list) live.current.runs.setData(list);
      if (list?.some((run) => run.fired_at >= since)) { setState("idle"); say(t("t.hasRun")); live.current.onLanded(); }
      else if (++tries >= 12) setState("slow");
      else timer = window.setTimeout(() => void look(), 5_000);
    };
    timer = window.setTimeout(() => void look(), 3_000);
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [state, spaceId, session, job.id, say]);
  const start = async () => {
    setState("starting"); setError("");
    request.current ??= crypto.randomUUID().replace(/-/g, "");
    try {
      const result = await runScheduledJobNow(spaceId, job.id, session, request.current);
      request.current = null;
      if (result.status === "queued") setState("running"); else { setState("idle"); void runs.reload(); onLanded(); }
    } catch (cause) {
      if (!(cause instanceof Error && (cause as { status?: number }).status === 0)) request.current = null;
      setState("idle"); setError(cause instanceof Error && !/^\w+_\w+$/.test(cause.message) ? cause.message : st("content.job.noStart"));
    }
  };
  return { state, error, start };
}

/** The buttons, what is waiting, and the runs of one piece of planned work. */
export function JobPage({ spaceId, session, job, jobs, part = "all", linkTo, onEdit, onGone }: Scope & { job: ScheduledJob; jobs: Jobs; part?: "all" | "runs"; linkTo: string; onEdit: () => void; onGone: () => void }) {
  const { confirm, say } = useFeedback();
  const { href } = useShell();
  const bot = useJobBot()(job), { edit } = useRights(bot);
  const runs = useLoad(() => listScheduledJobRuns(spaceId, job.id, session, 20), [spaceId, job.id]);
  const run = useRunNow({ spaceId, session, job, runs, onLanded: () => void jobs.reload() });
  const copy = () => { const url = window.location.origin + href(linkTo); navigator.clipboard.writeText(url).then(() => say(t("t.linkCopied")), () => say(url)); };
  return (
    <div className="n-stack">
      {job.pending_change && <Pending spaceId={spaceId} session={session} job={job} onDone={() => void jobs.reload()} />}
      {part === "all" && <>
        {job.goal && <p style={{ whiteSpace: "pre-wrap", lineHeight: 1.55 }}>{job.goal}</p>}
        <p className="n-grey n-small">{[
          job.enabled ? job.next_run_at ? st("content.job.next", { time: whenNext(job.next_run_at) }) : "" : st("content.paused"),
          job.tz ? st("content.job.zoneNote", { zone: job.tz }) : "", job.quiet_hours_start && job.quiet_hours_end ? st("content.job.quietRange", { from: job.quiet_hours_start, to: job.quiet_hours_end }) : "",
          job.approved_actions?.length ? st("content.job.mayDoCount", { count: job.approved_actions.length }) : st("content.job.asksFirst"), job.max_run_credits ? st("content.job.upTo", { count: job.max_run_credits }) : "",
        ].filter(Boolean).join(", ")}</p>
      </>}
      <div className="n-line">
        <Button tone="line" icon="play" busy={run.state === "starting" || run.state === "running"} disabled={!job.enabled} onClick={() => void run.start()}>{run.state === "running" ? st("content.job.running") : st("content.job.runNow")}</Button>
        {edit && <Button icon="edit" onClick={onEdit}>{st("content.change")}</Button>}
        <Menu align="left" label={st("content.moreFor", { name: job.name })} items={[
          { label: st("content.job.copyLink"), icon: "link", onSelect: copy },
          edit && { label: st("content.delete"), icon: "trash", bad: true, onSelect: () => confirm({ title: st("content.deleteNamed", { name: job.name }), text: st("content.job.deleteText"), yes: st("content.delete"), red: true, run: async () => { await deleteScheduledJob(spaceId, job.id, session); await jobs.reload(); onGone(); } }) },
        ]} />
        <span className="n-grey n-small">{!job.enabled ? st("content.job.turnOn") : run.state === "running" ? st("content.job.resultBelow") : run.state === "slow" ? st("content.job.slow") : ""}</span>
      </div>
      {run.error && <Note tone="bad">{run.error}</Note>}
      {runs.error ? <Failed onRetry={() => void runs.reload()}>{runs.error}</Failed> : !runs.data ? <Loading rows={2} /> : <Runs spaceId={spaceId} session={session} job={job} runs={runs.data} canCheck={edit} onChecked={() => void runs.reload()} />}
      {part === "all" && job.goal && <RunNote spaceId={spaceId} session={session} jobId={job.id} runs={runs.data?.length ?? 0} />}
      {part === "all" && job.goal && <JobChats spaceId={spaceId} session={session} jobId={job.id} runs={runs.data?.length ?? 0} />}
      <Changes key={job.id + job.updated_at} spaceId={spaceId} session={session} job={job} />
    </div>
  );
}

/** What one run leaves for the next. Only whoever made the schedule gets it; for anyone else nothing is shown. */
function RunNote({ spaceId, session, jobId, runs }: Scope & { jobId: string; runs: number }) {
  const note = useLoad(() => getScheduledJobNote(spaceId, jobId, session), [spaceId, jobId, runs]);
  const { busy, error, act } = useAct();
  const [draft, setDraft] = React.useState<string | null>(null);
  if (!note.data) return null;
  const { text, version, max, earlier } = note.data, value = draft ?? text;
  const save = (next: string) => void act("note", async () => {
    try { note.setData(await saveScheduledJobNote(spaceId, jobId, session, next, version)); }
    catch (cause) { if ((cause as { status?: number }).status !== 409) throw cause; void note.reload(); setDraft(null); throw new Error(st("content.job.noteChanged")); }
    setDraft(null);
  }, st("content.saved"));
  return (
    <More title={st("content.job.note")}>
      <Field label={st("content.job.note")} hint={st("content.job.noteHint")}><TextArea rows={4} maxLength={max} value={value} onChange={(event) => setDraft(event.target.value)} /></Field>
      <div className="n-line">
        <Button tone="line" busy={busy === "note"} disabled={value === text} onClick={() => save(value)}>{st("content.save")}</Button>
        {text && <Button tone="quiet" disabled={busy === "note"} onClick={() => save("")}>{st("content.job.noteClear")}</Button>}
      </div>
      {error && <Note tone="bad">{error}</Note>}
      <Versions versions={earlier.map((one) => ({ id: String(one.version), at: new Date(one.created_at).toISOString(), text: one.text }))} busy={busy === "note"} onRestore={save} />
    </More>
  );
}

/** Every chat this schedule has run in: the one it keeps now, and any from before it kept one. */
function JobChats({ spaceId, session, jobId, runs }: Scope & { jobId: string; runs: number }) {
  const { threads, spaceBot, go } = useShell();
  const loose = useLoad(async () => (await listSessions(spaceId, session, 100, "heartbeat")).filter((one) => one.schedule_id === jobId), [spaceId, jobId, runs]);
  const chats = [
    ...threads.filter((thread) => thread.schedule_id === jobId).map((thread) => ({ id: thread.id, at: thread.updated_at, path: threadPath(thread, spaceBot?.id) })),
    ...(loose.data ?? []).map((one) => ({ id: one.id, at: one.updated_at, path: `sessions/${one.id}` })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  if (!chats.length) return null;
  return <More title={st("content.job.chats")}><Rows>{chats.map((chat) => <Row key={chat.id} title={new Date(chat.at).toLocaleString(dateLocale(), { dateStyle: "medium", timeStyle: "short" })} onOpen={() => go(chat.path)} />)}</Rows></More>;
}

function Pending({ spaceId, session, job, onDone }: Scope & { job: ScheduledJob; onDone: () => void }) {
  const { busy, error, act } = useAct();
  const change = job.pending_change!;
  const decide = (answer: "approve" | "reject") => void act(answer, async () => { await decideScheduledJobChange(spaceId, job, change.revision_id, answer, session); onDone(); }, st(answer === "approve" ? "content.changed" : "content.job.left"));
  return (
    <div className="n-box n-stack" role="status">
      <strong>{st(change.author_kind === "bot" ? "content.job.botAsks" : "content.job.changeWaiting")}</strong>
      {change.cron_expression && change.cron_expression !== job.cron_expression && <span>{st("content.job.run", { when: whenWords(change.cron_expression) })}</span>}
      {change.tz && change.tz !== (job.tz ?? "UTC") && <span>{st("content.job.useZone", { zone: change.tz })}</span>}
      {change.goal !== null && change.goal !== job.goal && <span>{st("content.job.doThis", { goal: change.goal })}</span>}
      {change.can_decide ? <div className="n-line"><Button tone="dark" busy={busy === "approve"} onClick={() => decide("approve")}>{st("content.job.approve")}</Button><Button busy={busy === "reject"} onClick={() => decide("reject")}>{st("content.job.no")}</Button></div> : <span className="n-grey n-small">{st("content.job.ownerSays")}</span>}
      {error && <Note tone="bad">{error}</Note>}
    </div>
  );
}

function Runs({ spaceId, session, job, runs, canCheck, onChecked }: Scope & { job: ScheduledJob; runs: ScheduledJobRun[]; canCheck: boolean; onChecked: () => void }) {
  if (runs.length === 0) return <p className="n-grey">{st("content.job.notRun")}</p>;
  const slow = detectRuntimeAnomaly(runs);
  return (
    <div className="n-stack">
      {slow && <Note tone="warn">{st("content.job.slower", { count: Math.round(slow.ratio) })}</Note>}
      <Rows label={st("content.job.runs")}>{runs.map((run) => { const word = runWord(run); return (
        <React.Fragment key={run.id}>
          <Row title={<span title={new Date(run.fired_at).toLocaleString(dateLocale())}>{new Date(run.fired_at).toLocaleString(dateLocale(), { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>} sub={runLine(run)}><strong className="n-small" style={{ color: word.color }}>{word.text}</strong></Row>
          {run.outcome_status === "outcome_unknown" && run.run_id && canCheck && <CheckRun spaceId={spaceId} session={session} jobId={job.id} runId={run.run_id} onDone={onChecked} />}
        </React.Fragment>); })}</Rows>
    </div>
  );
}

/** We do not know whether it did its work, so a person looks and says so before it runs again. */
function CheckRun({ spaceId, session, jobId, runId, onDone }: Scope & { jobId: string; runId: string; onDone: () => void }) {
  const { busy, error, setError, act } = useAct();
  const [note, setNote] = React.useState("");
  const tell = (resolution: "effect_completed" | "verified_no_effect") => {
    if (note.trim().length < 20) { setError(st("content.job.writeMore")); return; }
    void act(resolution, async () => { await reconcileScheduledJobRun(spaceId, session, { jobId, runId, resolution, evidence: note.trim() }); onDone(); }, st("content.job.thanks"));
  };
  return (
    <div className="n-box n-stack">
      <Field label={st("content.job.didWork")} hint={st("content.job.didWorkHint")}><TextArea rows={2} value={note} onChange={(event) => setNote(event.target.value)} /></Field>
      <div className="n-line"><Button tone="line" busy={busy === "effect_completed"} onClick={() => tell("effect_completed")}>{st("content.job.yesDone")}</Button><Button tone="line" busy={busy === "verified_no_effect"} onClick={() => tell("verified_no_effect")}>{st("content.job.noNothing")}</Button></div>
      {error && <Note tone="bad">{error}</Note>}
    </div>
  );
}

function Changes({ spaceId, session, job }: Scope & { job: ScheduledJob }) {
  const { href } = useShell();
  const { data } = useLoad(async () => job.project_id ? jobChanges(await listScheduledJobRevisions(spaceId, job, session)) : [], [spaceId, job.id]);
  if (!data?.length) return null;
  return <More title={st("content.job.whatChanged")}><Rows>{data.map((one) => <Row key={one.id} title={one.title} sub={`${one.text}, ${ago(one.at)}`}>{one.chatId && <a className="n-link n-small" href={href(`sessions/${encodeURIComponent(one.chatId)}`)}>{st("content.job.openChat")}</a>}</Row>)}</Rows></More>;
}

export function JobRow({ job, jobs, spaceId, session, showBot, onOpen }: Scope & { job: ScheduledJob; jobs: Jobs; showBot: boolean; onOpen: () => void }) {
  const bot = useJobBot()(job), trouble = jobTrouble(job, isLate(job)), words = whenWords(job.cron_expression);
  return (
    <Row lead={showBot ? <Face bot={bot} name={job.name} /> : undefined} title={job.name || nameFrom(job.goal ?? st("content.job.planned"))} onOpen={onOpen}
      sub={<>{showBot && bot ? `${nameOf(bot)}, ${words}` : words.charAt(0).toUpperCase() + words.slice(1)}{trouble && <span style={{ color: "var(--t-orange)" }}>. {trouble}</span>}</>}>
      <JobSwitch job={job} jobs={jobs} spaceId={spaceId} session={session} />
    </Row>
  );
}
