"use client";

// One piece of planned work: its form, its page, its runs. Schedules and Workflows both show it.

import { t, dateLocale } from "@/lib/i18n/translator";
import * as React from "react";
import { detectRuntimeAnomaly, isJobOverdue } from "@naelao/events";
import { isWithinScheduledQuietHours } from "@naelao/types";
import {
  createScheduledJob, decideScheduledJobChange, deleteScheduledJob, listScheduledJobRevisions, listScheduledJobRuns, listScheduledJobs, reconcileScheduledJobRun, runScheduledJobNow, toggleScheduledJob, updateScheduledJob,
  type Project, type ScheduledJob, type ScheduledJobRevision, type ScheduledJobRun,
} from "@/lib/api";
import { Button, Failed, Field, Input, Loading, Menu, More, Note, Row, Rows, Segment, Select, Switch, TextArea, useFeedback, useLoad } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { useAct, useRights, type Scope } from "../bots/parts";
import { ago, whenNext } from "../work/format";
import { Face, nameOf } from "../work/parts";
import { DEFAULT_WHEN, RHYTHMS, WEEKDAYS, cronOf, jobChanges, jobTrouble, nameFrom, parseLimits, runLine, runWord, whenOf, whenWords, type When } from "./jobs";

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
  if (!edit) return <span className="n-grey n-small">{job.enabled ? "On" : "Paused"}</span>;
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
    if (!cronOf(when)) throw new Error("Say when it runs.");
    const body = { name: name.trim() || nameFrom(goal), goal: goal.trim(), cron_expression: cronOf(when), tz: tz.trim() || "UTC", quiet_hours_start: quiet.from, quiet_hours_end: quiet.to, quiet_hours_timezone: quiet.tz.trim() || "UTC", ...parseLimits(limits) };
    if (Boolean(quiet.from) !== Boolean(quiet.to)) throw new Error("Give quiet hours both a start and an end.");
    const picked = own ?? shell.botById(botId);
    const id = job ? (await updateScheduledJob(spaceId, job.id, session, body), job.id) : (await createScheduledJob(spaceId, session, { ...body, ...(picked && picked.role !== "space" ? { project_id: picked.id } : {}) })).id;
    if (!job) { setGoal(""); setName(""); }
    onSaved(id);
  }, job ? "Saved" : "Added. It is on.");
  if (!own && !job && choices.length === 0) return null;
  return (
    <form className="n-stack" onSubmit={(event) => { event.preventDefault(); setError(""); void save(); }}>
      <Field label="What should happen">{job ? <TextArea rows={4} value={goal} onChange={(event) => setGoal(event.target.value)} /> : <Input value={goal} maxLength={2000} placeholder="Send me next week's bookings" onChange={(event) => setGoal(event.target.value)} />}</Field>
      {job && <Field label="Name"><Input value={name} onChange={(event) => setName(event.target.value)} /></Field>}
      {!own && !job && (choices.length > 5 ? <Select aria-label="Which bot" value={botId} onChange={(event) => setBotId(event.target.value)}>{choices.map((bot) => <option key={bot.id} value={bot.id}>{nameOf(bot)}</option>)}</Select>
        : <div><Segment label="Which bot" value={botId} options={choices.map((bot) => ({ value: bot.id, label: nameOf(bot) }))} onChange={setBotId} /></div>)}
      <div className="n-line">
        <Segment label="How often" value={when.rhythm} options={when.rhythm === "custom" ? [...RHYTHMS, { value: "custom", label: "Own times" }] : RHYTHMS} onChange={(rhythm) => setWhen({ ...when, rhythm })} />
        {when.rhythm === "week" && <Select aria-label="Day" style={{ width: "auto" }} value={when.weekday} onChange={(event) => setWhen({ ...when, weekday: Number(event.target.value) })}>{WEEKDAYS.map((day, index) => <option key={day} value={index}>{day}</option>)}</Select>}
        {["day", "weekdays", "week"].includes(when.rhythm) && <Input type="time" aria-label="At" required style={{ width: 120 }} value={when.time} onChange={(event) => setWhen({ ...when, time: event.target.value })} />}
      </div>
      <More title="Limits and quiet hours">
        <Field label="Time zone"><Input list="n-zones" value={tz} onChange={(event) => setTz(event.target.value)} /></Field>
        <datalist id="n-zones">{Intl.supportedValuesOf("timeZone").map((one) => <option key={one} value={one} />)}</datalist>
        <Field label="Exact timetable" hint="For other rhythms, in cron form. 0 9 1 * * is the first of each month at 09:00."><Input value={cronOf(when)} onChange={(event) => setWhen({ ...when, rhythm: "custom", cron: event.target.value })} /></Field>
        <div className="n-line"><Field label="Quiet from"><Input type="time" value={quiet.from} onChange={(event) => setQuiet({ ...quiet, from: event.target.value })} /></Field><Field label="Until"><Input type="time" value={quiet.to} onChange={(event) => setQuiet({ ...quiet, to: event.target.value })} /></Field><Field label="In time zone"><Input list="n-zones" value={quiet.tz} onChange={(event) => setQuiet({ ...quiet, tz: event.target.value })} /></Field></div>
        <p className="n-grey n-small">Work waits until quiet hours end. What it missed runs once.</p>
        <Field label="May do without asking" hint="Names of actions, with commas between them. Leave it empty and it only reads. Actions that always need your OK still ask."><Input value={limits.actions} onChange={(event) => setLimits({ ...limits, actions: event.target.value })} /></Field>
        <Field label="Most credits per run" hint="0 means no extra limit. Needed when it may act without asking."><Input type="number" min={0} max={1_000_000} value={limits.credits} onChange={(event) => setLimits({ ...limits, credits: event.target.value })} /></Field>
        <Field label="Only message these people" hint={now ? `Now: ${now.recipients ? `${now.recipients} allowed` : "anyone"}, ${now.max_messages_per_run || "any number"} per run, ${now.max_messages_per_day || "any number"} per day. Fill in only what should change.` : "Email addresses or phone numbers with +, one on each line. Empty means anyone."}><TextArea rows={2} value={limits.people} onChange={(event) => setLimits({ ...limits, people: event.target.value })} /></Field>
        {Boolean(now?.recipients) && <label className="n-line"><input type="checkbox" checked={limits.anyone} onChange={(event) => setLimits({ ...limits, anyone: event.target.checked })} />Allow anyone again</label>}
        <div className="n-line"><Field label="Most messages per run"><Input type="number" min={0} value={limits.perRun} onChange={(event) => setLimits({ ...limits, perRun: event.target.value })} /></Field><Field label="Per day"><Input type="number" min={0} value={limits.perDay} onChange={(event) => setLimits({ ...limits, perDay: event.target.value })} /></Field></div>
      </More>
      {error && <Note tone="bad">{error}</Note>}
      <div className="n-line"><Button type="submit" tone="dark" busy={busy === "save"} disabled={!goal.trim()}>{job ? "Save" : "Add"}</Button>{onCancel && <Button onClick={onCancel}>Cancel</Button>}</div>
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
      setState("idle"); setError(cause instanceof Error && !/^\w+_\w+$/.test(cause.message) ? cause.message : "It did not start. Try again.");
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
          job.enabled ? job.next_run_at ? `Next: ${whenNext(job.next_run_at)}` : "" : "Paused",
          job.tz ? `times are in ${job.tz}` : "", job.quiet_hours_start && job.quiet_hours_end ? `quiet ${job.quiet_hours_start} to ${job.quiet_hours_end}` : "",
          job.approved_actions?.length ? `may do ${job.approved_actions.length} things without asking` : "asks before it acts", job.max_run_credits ? `up to ${job.max_run_credits} credits a run` : "",
        ].filter(Boolean).join(", ")}</p>
      </>}
      <div className="n-line">
        <Button tone="line" icon="play" busy={run.state === "starting" || run.state === "running"} disabled={!job.enabled} onClick={() => void run.start()}>{run.state === "running" ? "Running" : "Run now"}</Button>
        {edit && <Button icon="edit" onClick={onEdit}>Change</Button>}
        <Menu align="left" label={`More for ${job.name}`} items={[
          { label: "Copy link", icon: "link", onSelect: copy },
          edit && { label: "Delete", icon: "trash", bad: true, onSelect: () => confirm({ title: `Delete ${job.name}?`, text: "It stops running, and its history goes too. Pause it if you may want it back.", yes: "Delete", red: true, run: async () => { await deleteScheduledJob(spaceId, job.id, session); await jobs.reload(); onGone(); } }) },
        ]} />
        <span className="n-grey n-small">{!job.enabled ? "Turn it on to run it" : run.state === "running" ? "The result shows up below" : run.state === "slow" ? "Still running. Look again in a minute." : ""}</span>
      </div>
      {run.error && <Note tone="bad">{run.error}</Note>}
      {runs.error ? <Failed onRetry={() => void runs.reload()}>{runs.error}</Failed> : !runs.data ? <Loading rows={2} /> : <Runs spaceId={spaceId} session={session} job={job} runs={runs.data} canCheck={edit} onChecked={() => void runs.reload()} />}
      <Changes key={job.id + job.updated_at} spaceId={spaceId} session={session} job={job} />
    </div>
  );
}

function Pending({ spaceId, session, job, onDone }: Scope & { job: ScheduledJob; onDone: () => void }) {
  const { busy, error, act } = useAct();
  const change = job.pending_change!;
  const decide = (answer: "approve" | "reject") => void act(answer, async () => { await decideScheduledJobChange(spaceId, job, change.revision_id, answer, session); onDone(); }, answer === "approve" ? "Changed" : "Left as it was");
  return (
    <div className="n-box n-stack" role="status">
      <strong>{change.author_kind === "bot" ? "The bot asks for a change" : "A change is waiting"}</strong>
      {change.cron_expression && change.cron_expression !== job.cron_expression && <span>Run {whenWords(change.cron_expression)}</span>}
      {change.tz && change.tz !== (job.tz ?? "UTC") && <span>Use the time zone {change.tz}</span>}
      {change.goal !== null && change.goal !== job.goal && <span>Do this: {change.goal}</span>}
      {change.can_decide ? <div className="n-line"><Button tone="dark" busy={busy === "approve"} onClick={() => decide("approve")}>Approve</Button><Button busy={busy === "reject"} onClick={() => decide("reject")}>No</Button></div> : <span className="n-grey n-small">Only the bot&apos;s owner can say yes.</span>}
      {error && <Note tone="bad">{error}</Note>}
    </div>
  );
}

function Runs({ spaceId, session, job, runs, canCheck, onChecked }: Scope & { job: ScheduledJob; runs: ScheduledJobRun[]; canCheck: boolean; onChecked: () => void }) {
  if (runs.length === 0) return <p className="n-grey">It has not run yet.</p>;
  const slow = detectRuntimeAnomaly(runs);
  return (
    <div className="n-stack">
      {slow && <Note tone="warn">The last run took {Math.round(slow.ratio)} times longer than usual.</Note>}
      <Rows label="Runs">{runs.map((run) => { const word = runWord(run); return (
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
    if (note.trim().length < 20) { setError("Write a little more about what you checked, at least 20 letters."); return; }
    void act(resolution, async () => { await reconcileScheduledJobRun(spaceId, session, { jobId, runId, resolution, evidence: note.trim() }); onDone(); }, "Thank you. It can run again.");
  };
  return (
    <div className="n-box n-stack">
      <Field label="Did it do its work?" hint="Look where it should have changed something, then write down what you saw."><TextArea rows={2} value={note} onChange={(event) => setNote(event.target.value)} /></Field>
      <div className="n-line"><Button tone="line" busy={busy === "effect_completed"} onClick={() => tell("effect_completed")}>Yes, it was done</Button><Button tone="line" busy={busy === "verified_no_effect"} onClick={() => tell("verified_no_effect")}>No, nothing happened</Button></div>
      {error && <Note tone="bad">{error}</Note>}
    </div>
  );
}

function Changes({ spaceId, session, job }: Scope & { job: ScheduledJob }) {
  const { href } = useShell();
  const { data } = useLoad(async () => job.project_id ? jobChanges(await listScheduledJobRevisions(spaceId, job, session)) : [], [spaceId, job.id]);
  if (!data?.length) return null;
  return <More title="What changed"><Rows>{data.map((one) => <Row key={one.id} title={one.title} sub={`${one.text}, ${ago(one.at)}`}>{one.chatId && <a className="n-link n-small" href={href(`sessions/${encodeURIComponent(one.chatId)}`)}>Open the chat</a>}</Row>)}</Rows></More>;
}

export function JobRow({ job, jobs, spaceId, session, showBot, onOpen }: Scope & { job: ScheduledJob; jobs: Jobs; showBot: boolean; onOpen: () => void }) {
  const bot = useJobBot()(job), trouble = jobTrouble(job, isLate(job)), words = whenWords(job.cron_expression);
  return (
    <Row lead={showBot ? <Face bot={bot} name={job.name} /> : undefined} title={job.name || nameFrom(job.goal ?? "Planned work")} onOpen={onOpen}
      sub={<>{showBot && bot ? `${nameOf(bot)}, ${words}` : words.charAt(0).toUpperCase() + words.slice(1)}{trouble && <span style={{ color: "var(--t-orange)" }}>. {trouble}</span>}</>}>
      <JobSwitch job={job} jobs={jobs} spaceId={spaceId} session={session} />
    </Row>
  );
}
