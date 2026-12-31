"use client";

// The pieces of the dashboard. Each is also a small panel of its own.

import { dateLocale } from "@/lib/i18n/translator";
import * as React from "react";
import { getSpaceAnalytics, listScheduledJobs, type Project, type SessionCredentials } from "@/lib/api";
import { normalizeSpaceAnalytics } from "@/lib/analytics-normalize";
import { botAccent } from "../../avatar";
import { Bar, Button, Failed, Loading, PanelHead, Row, Rows, useLoad } from "../../kit";
import { useShell, useThreadStates } from "../../shell/ShellData";
import { botsOf, crewRows, finishedThreads, realThreads, upcoming, workLanes, type CrewRow, type CrewState } from "./crew";
import { ago, clock, count, whenNext } from "./format";
import { Big, Bigs, Blank, Face, SoftLine, SoftLines, nameOf, threadPath } from "./parts";
import { oldestFirst } from "./requests";

type Scope = { spaceId: string; session: SessionCredentials };
export type Period = "7d" | "14d" | "30d" | "90d";
export const useAnalytics = ({ spaceId, session }: Scope, period: Period) => useLoad(async () => normalizeSpaceAnalytics(await getSpaceAnalytics(spaceId, session, period)), [spaceId, period]);

const change = (percent: number | null, than: string) => percent === null ? null : percent === 0 ? `Same as ${than}` : `${Math.abs(percent).toLocaleString(dateLocale())}% ${percent > 0 ? "more" : "less"} than ${than}`;

export function WeekNumbers({ period = "7d", short, ...scope }: Scope & { period?: Period; short?: boolean }) {
  const { approvals, spaceId, plan, go } = useShell();
  const { data, error, reload } = useAnalytics(scope, period);
  const waiting = approvals.filter((item) => item.space_id === spaceId).sort(oldestFirst);
  const before = period === "7d" ? "last week" : "the time before";
  if (error) return <div style={{ marginTop: 14 }}><Failed onRetry={() => void reload()}>The numbers did not load. {error}</Failed></div>;
  if (!data) return <div style={{ marginTop: 14 }}><Loading rows={2} /></div>;
  const { runs, credits } = data, included = plan?.plan?.included_credits;
  if (short) return (
    <SoftLines>
      <SoftLine end={runs.failed ? `${runs.failed} failed` : undefined}>{count(runs.completed, "run")} finished</SoftLine>
      <SoftLine>{count(credits.used, "credit")} used</SoftLine>
      <SoftLine onOpen={() => go("approvals")}>{waiting.length ? `${waiting.length} waiting on you` : "Nothing waiting on you"}</SoftLine>
    </SoftLines>);
  return (
    <Bigs>
      <Big value={runs.completed.toLocaleString(dateLocale())} label="Runs finished" onOpen={() => go("analytics")} note={runs.failed ? `${runs.failed} of ${runs.total} failed` : runs.total ? change(runs.vs_prior_period, before) ?? "None failed" : "No runs yet"} />
      <Big value={waiting.length} label="Waiting on you" tone={waiting.length ? "warn" : undefined} onOpen={() => go("approvals")} note={waiting[0] ? `Oldest: ${ago(waiting[0].created_at)}` : "Nothing to decide"} />
      <Big value={credits.used.toLocaleString(dateLocale())} label="Credits used" onOpen={() => go("usage")} note={change(credits.vs_prior_period, before) ?? (included ? `Your plan has ${included.toLocaleString(dateLocale())} a month` : null)} />
      <Big value={runs.success_rate === null ? "–" : `${Math.round(runs.success_rate * 100)}%`} label="Went well" onOpen={() => go("analytics/problems")} note={runs.success_rate === null ? "Not enough runs yet" : "Finished without failing"} />
    </Bigs>);
}

export const STATE_LABEL: Record<CrewState, string> = { you: "Needs you", working: "Working", done: "Done", paused: "Paused", idle: "Free" };
const STATE_COLOR: Record<CrewState, string> = { you: "var(--t-amber)", working: "var(--t-green)", done: "var(--grey)", paused: "var(--grey)", idle: "var(--grey)" };
export function useCrew(): CrewRow[] {
  const { bots, threads, approvals, liveRuns, spaceId } = useShell();
  const stateOf = useThreadStates(React.useMemo(() => realThreads(threads).slice(0, 24), [threads]));
  return crewRows(bots, threads, approvals.filter((item) => item.space_id === spaceId), liveRuns, Date.now(), (thread) => stateOf(thread) === "running");
}
const useOpenCrew = () => { const { go, spaceBot } = useShell(); return (row: CrewRow) => go(row.thread ? threadPath(row.thread, spaceBot?.id) : `bots/${row.bot.id}`); };

export function CrewShort() {
  const crew = useCrew(), open = useOpenCrew(), { go } = useShell();
  if (!crew.length) return <SoftLines><span className="n-grey">No bots yet.</span><Button size="small" tone="line" style={{ alignSelf: "flex-start" }} onClick={() => go("agents/new")}>Hire a bot</Button></SoftLines>;
  return <SoftLines>{crew.slice(0, 5).map((row) => <SoftLine key={row.bot.id} onOpen={() => open(row)} end={<span style={{ color: STATE_COLOR[row.state] }}>{STATE_LABEL[row.state]}</span>}>{row.bot.name}{row.bot.description ? ` · ${row.bot.description}` : ""}</SoftLine>)}</SoftLines>;
}
export function CrewTable({ limit }: { limit?: number }) {
  const crew = useCrew(), open = useOpenCrew(), { go } = useShell();
  if (!crew.length) return <Blank title="No bots yet" action={<Button tone="dark" onClick={() => go("agents/new")}>Hire your first bot</Button>}>Describe a job and Naelao sets the bot up.</Blank>;
  return (
    <><div className="n-rows">{crew.slice(0, limit).map((row) => (
      <button key={row.bot.id} type="button" onClick={() => open(row)} style={{ width: "100%", display: "flex", flexWrap: "wrap", alignItems: "center", gap: "4px 12px", minHeight: 54, padding: "9px 0", border: 0, borderTop: "1px solid var(--line)", background: "none", textAlign: "start" }}>
        <Face bot={row.bot} /><strong style={{ flex: "0 0 70px", fontSize: 14, overflowWrap: "anywhere" }}>{row.bot.name}</strong>
        <span style={{ flex: "1 1 60px", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{row.doing}</span>
        {row.progress > 0 ? <span style={{ flex: "none", width: 90 }}><Bar value={row.progress} color={botAccent(row.bot.id, row.bot.avatar_key).hex} /></span> : null}
        <strong style={{ flex: "none", width: 74, marginInlineStart: "auto", textAlign: "end", fontSize: 12, color: STATE_COLOR[row.state] }}>{STATE_LABEL[row.state]}</strong>
      </button>))}</div>
      {limit && crew.length > limit ? <Button size="small" className="n-grey" style={{ alignSelf: "flex-start" }} onClick={() => go("bots")}>All {crew.length} bots</Button> : null}</>);
}

export function ComingUp({ spaceId, session, small }: Scope & { small: boolean }) {
  const { botById, go } = useShell();
  const { data, error, reload } = useLoad(() => listScheduledJobs(spaceId, session, { projectId: null, visibleProjects: true }), [spaceId]);
  const next = upcoming(data ?? []);
  const head = <PanelHead title={next.slice(0, 4).some((job) => !/^\d/.test(whenNext(job.next_run_at!))) ? "Coming up" : "Coming up today"} />;
  if (error) return <>{head}<div style={{ marginTop: 10 }}><Failed onRetry={() => void reload()}>The schedule did not load.</Failed></div></>;
  if (!data) return <>{head}<div style={{ marginTop: 10 }}><Loading /></div></>;
  if (!next.length) return <>{head}{small ? <SoftLines><span className="n-grey">Nothing is planned.</span><Button size="small" tone="line" style={{ alignSelf: "flex-start" }} onClick={() => go("schedules")}>Plan something</Button></SoftLines>
    : <Blank title="Nothing is planned" action={<Button tone="dark" onClick={() => go("schedules")}>Plan something</Button>}>Work that bots do by themselves shows up here before it runs.</Blank>}</>;
  if (small) return <>{head}<SoftLines>{next.slice(0, 4).map((job) => { const bot = botById(job.project_id); return <SoftLine key={job.id} end={whenNext(job.next_run_at!)} onOpen={() => go(`schedules/${job.id}`)}>{job.name || job.goal || (bot ? `${nameOf(bot)} works` : "Planned work")}</SoftLine>; })}</SoftLines></>;
  return <>{head}<div style={{ marginTop: 12 }}><Rows>{next.slice(0, 30).map((job) => { const bot = botById(job.project_id); return <Row key={job.id} lead={<Face bot={bot} name={job.name} />} title={job.name || "Planned work"} sub={bot ? nameOf(bot) : undefined} onOpen={() => go(`schedules/${job.id}`)}><span className="n-grey" style={{ marginInlineEnd: 4 }}>{whenNext(job.next_run_at!)}</span></Row>; })}</Rows></div></>;
}

export function WorkedWhen({ small }: { small: boolean }) {
  const { threads, botById, go, spaceBot } = useShell();
  const { from, lanes } = workLanes(threads, (id) => Boolean(botById(id)));
  if (!lanes.length) return small ? <SoftLines><span className="n-grey">Nobody has worked yet today.</span></SoftLines> : <Blank title="Nobody has worked yet today">Each bot gets a line here as soon as it starts.</Blank>;
  return (
    <div style={{ marginTop: small ? 8 : 18 }}>
      {lanes.slice(0, small ? 5 : 20).map((lane) => { const bot = botById(lane.botId) as Project, color = botAccent(bot.id, bot.avatar_key).hex; return (
        <div key={lane.botId} style={{ display: "flex", alignItems: "center", gap: 10, minHeight: small ? 32 : 42 }}>
          <span className="n-small" style={{ flex: `0 0 ${small ? 56 : 90}px`, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{nameOf(bot)}</span>
          <span style={{ position: "relative", flex: 1, height: 12, borderRadius: 4, background: "var(--soft)" }}>
            {lane.spans.map((span) => { const thread = threads.find((item) => item.id === span.id); return <button key={span.id} type="button" title={span.title} aria-label={`${nameOf(bot)}: ${span.title}`} onClick={() => { if (thread) go(threadPath(thread, spaceBot?.id)); }} style={{ position: "absolute", left: `${span.left}%`, width: `${Math.min(span.width, 100 - span.left)}%`, minWidth: 6, top: 0, height: 12, padding: 0, border: 0, borderRadius: 4, background: color }} />; })}
          </span>
        </div>); })}
      <span className="n-grey n-small">{clock(from)} to now</span>
    </div>);
}

export function FinishedList({ bot, small }: { bot?: Project | undefined; small: boolean }) {
  const { threads, threadsReady, botById, spaceBot, go } = useShell();
  const mine = bot && bot.role !== "space" ? bot : undefined;
  const { done, items } = finishedThreads(threads, mine?.id);
  const head = <PanelHead title={done || !items.length ? "Finished recently" : "Latest work"} />;
  const who = (thread: (typeof items)[number]) => botsOf(thread).map(botById).filter((item): item is Project => Boolean(item)).map(nameOf).join(", ");
  if (!threadsReady) return <>{head}<div style={{ marginTop: 10 }}><Loading /></div></>;
  if (!items.length) return <>{head}{small ? <SoftLines><span className="n-grey">Nothing finished yet.</span></SoftLines> : <Blank title="Nothing finished yet" action={<Button tone="dark" onClick={() => go(mine ? `bots/${mine.id}/new` : "new")}>Start something</Button>}>What {mine ? mine.name : "the crew"} gets done shows up here.</Blank>}</>;
  if (small) return <>{head}<SoftLines>{items.slice(0, 4).map((thread) => <SoftLine key={thread.id} end={mine ? ago(thread.updated_at) : who(thread)} onOpen={() => go(threadPath(thread, spaceBot?.id))}>{thread.title ?? "Untitled session"}</SoftLine>)}</SoftLines></>;
  return <>{head}<div style={{ marginTop: 12 }}><Rows>{items.slice(0, 40).map((thread) => <Row key={thread.id} lead={<Face bot={botById(thread.project_id)} name={thread.title ?? undefined} />} title={thread.title ?? "Untitled session"} sub={`${who(thread) || "A bot"} · ${ago(thread.updated_at)}`} onOpen={() => go(threadPath(thread, spaceBot?.id))} />)}</Rows></div></>;
}
