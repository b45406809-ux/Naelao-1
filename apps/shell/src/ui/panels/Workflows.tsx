"use client";

import * as React from "react";
import { listScheduledJobRuns, type ScheduledJob } from "@/lib/api";
import { Icon } from "../icons";
import { Button, Empty, Failed, Loading, More, Note, PanelHead, Rows, Segment, Select, useLoad } from "../kit";
import { useSession } from "../shell/SessionContext";
import { useShell } from "../shell/ShellData";
import { JobForm, JobPage, JobRow, JobSwitch, useJobBot, useJobs } from "./content/Job";
import { runGood, runWord, whenWords } from "./content/jobs";
import type { PanelProps } from "./registry";
import { ago, cap, whenNext } from "./work/format";
import { Face, SoftLine, SoftLines, nameOf } from "./work/parts";

const StepBuilder = React.lazy(() => import("./content/StepBuilder"));
type Tab = "steps" | "runs" | "new";

export default function Workflows({ spaceId, session, bot, small, rest }: PanelProps) {
  const { bots, go } = useShell();
  const { openPanel, draft, showChat } = useSession();
  const own = bot && bot.role !== "space" ? bot : undefined;
  const jobs = useJobs(spaceId, session, own);
  const { data, error, reload } = jobs;
  const botOf = useJobBot();
  const [openId, setOpenId] = React.useState<string | null>(() => rest[0] ?? new URLSearchParams(window.location.search).get("workflow"));
  const [tab, setTab] = React.useState<Tab>("steps");
  const [editing, setEditing] = React.useState(false);
  const [builderBot, setBuilderBot] = React.useState("");
  const job = data?.find((item) => item.id === openId) ?? data?.find((item) => item.enabled) ?? data?.[0];
  const show = (id: string) => { setOpenId(id); setTab("steps"); setEditing(false); };
  if (small) return <><PanelHead title="Workflows" />{error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading /> : <SoftLines>
    {data.length === 0 ? <span className="n-grey">Work that runs in steps shows up here.</span> : data.slice(0, 4).map((item) => <SoftLine key={item.id} end={item.enabled ? "On" : "Paused"} onOpen={() => openPanel("workflows")}>{item.name}</SoftLine>)}</SoftLines>}</>;
  if (error) return <div className="n-stack"><PanelHead title="Workflows" /><Failed onRetry={() => void reload()}>{error}</Failed></div>;
  if (!data) return <div className="n-stack"><PanelHead title="Workflows" /><Loading rows={4} /></div>;
  const making = tab === "new" || !job;
  const builderId = own?.id ?? (builderBot || bots[0]?.id);
  return (
    <div className="n-stack">
      <PanelHead title={making ? "New workflow" : job.name}>
        {job && <Segment label="Show" value={tab} options={[{ value: "steps", label: "Steps" }, { value: "runs", label: "Runs" }, { value: "new", label: "New" }]} onChange={(next) => { setTab(next); setEditing(false); }} />}
      </PanelHead>
      {making ? (bots.length === 0 && !own ? <Empty title="Hire a bot first"><span>Each workflow runs on a bot, with its own files and rules.</span><Button tone="dark" onClick={() => go("agents/new")}>Hire a bot</Button></Empty> : <>
        <p className="n-lead">One sentence is enough. It only reads and asks you before it acts, until you allow more.</p>
        <JobForm spaceId={spaceId} session={session} own={own} onSaved={(id) => void reload().then(() => show(id))} />
        <More title="Build it from exact steps">
          {!own && bots.length > 1 && <Select aria-label="Which bot" value={builderId} onChange={(event) => setBuilderBot(event.target.value)}>{bots.map((one) => <option key={one.id} value={one.id}>{one.name}</option>)}</Select>}
          {builderId && <React.Suspense fallback={<Loading />}><StepBuilder key={builderId} spaceId={spaceId} session={session} projectId={builderId} /></React.Suspense>}
        </More>
      </>)
        : editing ? <JobForm key={job.updated_at} spaceId={spaceId} session={session} job={job} own={own} onCancel={() => setEditing(false)} onSaved={() => { setEditing(false); void reload(); }} />
          : tab === "runs" ? <JobPage key={job.id} part="runs" spaceId={spaceId} session={session} job={job} jobs={jobs} linkTo={`workflows/${job.id}`} onEdit={() => setEditing(true)} onGone={() => setOpenId(null)} />
            : <>
              <StepMap key={job.id} spaceId={spaceId} session={session} job={job} />
              <div className="n-line">
                <JobSwitch job={job} jobs={jobs} spaceId={spaceId} session={session} />
                <Button icon="edit" onClick={() => setEditing(true)}>Change</Button>
                <Button onClick={() => { draft(`About the workflow "${job.name}": `); showChat(); }}>Ask about it</Button>
                {!own && botOf(job) && <Button className="n-push" onClick={() => go(`bots/${botOf(job)!.id}`)}>Open {nameOf(botOf(job)!)}</Button>}
              </div>
              {job.pending_change && <Note tone="warn">A change is waiting for an OK. Open Runs to see it.</Note>}
            </>}
      {data.length > 0 && <Rows label="All workflows">{data.map((item) => <JobRow key={item.id} job={item} jobs={jobs} spaceId={spaceId} session={session} showBot={!own} onOpen={() => show(item.id)} />)}</Rows>}
    </div>
  );
}

/** Drawn from the planned work itself, and marked with how its latest run went. */
function StepMap({ spaceId, session, job }: Pick<PanelProps, "spaceId" | "session"> & { job: ScheduledJob }) {
  const bot = useJobBot()(job), who = bot ? nameOf(bot) : "The bot";
  const { data: runs } = useLoad(() => listScheduledJobRuns(spaceId, job.id, session, 20), [spaceId, job.id, job.last_run_at]);
  const last = runs?.find((run) => run.outcome_status !== "skipped"), word = last && runWord(last);
  const counted = runs?.filter((run) => run.outcome_status !== "skipped") ?? [];
  const actions = job.approved_actions ?? [];
  return (
    <div style={{ padding: "26px 16px", borderRadius: 18, background: "radial-gradient(var(--rule) 1px, transparent 1.2px) 0 0 / 18px 18px, var(--soft)", display: "flex", flexDirection: "column", alignItems: "center" }}>
      <ol aria-label={`Steps of ${job.name}`} style={{ listStyle: "none", margin: 0, padding: 0, width: "100%", maxWidth: 380 }}>
        <Node lead={<Icon name="clock" />} title={cap(whenWords(job.cron_expression))} sub={!job.enabled ? "Paused" : job.next_run_at ? `Next: ${whenNext(job.next_run_at)}` : undefined} first />
        <Node lead={<Face bot={bot} name={job.name} size={26} />} title={job.goal?.trim() || "Does its usual work"} sub={<>{who}{word && <span style={{ color: word.color }}>, {word.text.toLowerCase()} {ago(last!.fired_at)}</span>}</>} />
        {actions.map((action) => <Node key={action} lead={<Icon name="check" />} title={action} sub="Without asking you" />)}
        <Node lead={<Icon name="shield" />} title={actions.length ? "Asks before anything else" : "Asks before it acts"} sub={job.max_run_credits ? `Up to ${job.max_run_credits} credits a run` : undefined} />
      </ol>
      {counted.length > 0 && <span className="n-grey n-small" style={{ marginTop: 14 }}>{counted.filter(runGood).length} of the last {counted.length} runs went well{bot?.daily_spend_cap_credits ? `. ${who} may use ${bot.daily_spend_cap_credits} credits a day` : ""}</span>}
    </div>
  );
}
function Node({ lead, title, sub, first }: { lead: React.ReactNode; title: React.ReactNode; sub?: React.ReactNode; first?: boolean }) {
  return (
    <li>
      {!first && <span aria-hidden="true" style={{ display: "block", width: 1, height: 20, margin: "0 auto", background: "var(--rule)" }} />}
      <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 14px", borderRadius: 16, background: "var(--card)", border: "1px solid var(--line)" }}>{lead}<span className="n-row-text"><strong style={{ overflowWrap: "anywhere" }}>{title}</strong>{sub && <span className="n-row-sub">{sub}</span>}</span></div>
    </li>
  );
}
