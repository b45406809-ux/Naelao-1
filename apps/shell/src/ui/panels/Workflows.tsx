"use client";

import { t } from "@/lib/i18n/screens/panels-b";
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
  if (small) return <><PanelHead title={t("panelsB.wf.title")} />{error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading /> : <SoftLines>
    {data.length === 0 ? <span className="n-grey">{t("panelsB.wf.smallEmpty")}</span> : data.slice(0, 4).map((item) => <SoftLine key={item.id} end={item.enabled ? t("panelsB.wf.on") : t("panelsB.wf.paused")} onOpen={() => openPanel("workflows")}>{item.name}</SoftLine>)}</SoftLines>}</>;
  if (error) return <div className="n-stack"><PanelHead title={t("panelsB.wf.title")} /><Failed onRetry={() => void reload()}>{error}</Failed></div>;
  if (!data) return <div className="n-stack"><PanelHead title={t("panelsB.wf.title")} /><Loading rows={4} /></div>;
  const making = tab === "new" || !job;
  const builderId = own?.id ?? (builderBot || bots[0]?.id);
  return (
    <div className="n-stack">
      <PanelHead title={making ? t("panelsB.wf.new") : job.name}>
        {job && <Segment label={t("panelsB.wf.show")} value={tab} options={[{ value: "steps", label: t("panelsB.wf.steps") }, { value: "runs", label: t("panelsB.wf.runs") }, { value: "new", label: t("panelsB.wf.newTab") }]} onChange={(next) => { setTab(next); setEditing(false); }} />}
      </PanelHead>
      {making ? (bots.length === 0 && !own ? <Empty title={t("panelsB.wf.hireFirst")}><span>{t("panelsB.wf.hireText")}</span><Button tone="dark" onClick={() => go("agents/new")}>{t("panelsB.wf.hire")}</Button></Empty> : <>
        <p className="n-lead">{t("panelsB.wf.oneSentence")}</p>
        <JobForm spaceId={spaceId} session={session} own={own} onSaved={(id) => void reload().then(() => show(id))} />
        <More title={t("panelsB.wf.exact")}>
          {!own && bots.length > 1 && <Select aria-label={t("panelsB.wf.whichBot")} value={builderId} onChange={(event) => setBuilderBot(event.target.value)}>{bots.map((one) => <option key={one.id} value={one.id}>{one.name}</option>)}</Select>}
          {builderId && <React.Suspense fallback={<Loading />}><StepBuilder key={builderId} spaceId={spaceId} session={session} projectId={builderId} /></React.Suspense>}
        </More>
      </>)
        : editing ? <JobForm key={job.updated_at} spaceId={spaceId} session={session} job={job} own={own} onCancel={() => setEditing(false)} onSaved={() => { setEditing(false); void reload(); }} />
          : tab === "runs" ? <JobPage key={job.id} part="runs" spaceId={spaceId} session={session} job={job} jobs={jobs} linkTo={`workflows/${job.id}`} onEdit={() => setEditing(true)} onGone={() => setOpenId(null)} />
            : <>
              <StepMap key={job.id} spaceId={spaceId} session={session} job={job} />
              <div className="n-line">
                <JobSwitch job={job} jobs={jobs} spaceId={spaceId} session={session} />
                <Button icon="edit" onClick={() => setEditing(true)}>{t("panelsB.wf.change")}</Button>
                <Button onClick={() => { draft(`About the workflow "${job.name}": `); showChat(); }}>{t("panelsB.wf.askAbout")}</Button>
                {!own && botOf(job) && <Button className="n-push" onClick={() => go(`bots/${botOf(job)!.id}`)}>{t("panelsB.wf.open", { name: nameOf(botOf(job)!) })}</Button>}
              </div>
              {job.pending_change && <Note tone="warn">{t("panelsB.wf.pending")}</Note>}
            </>}
      {data.length > 0 && <Rows label={t("panelsB.wf.all")}>{data.map((item) => <JobRow key={item.id} job={item} jobs={jobs} spaceId={spaceId} session={session} showBot={!own} onOpen={() => show(item.id)} />)}</Rows>}
    </div>
  );
}

/** Drawn from the planned work itself, and marked with how its latest run went. */
function StepMap({ spaceId, session, job }: Pick<PanelProps, "spaceId" | "session"> & { job: ScheduledJob }) {
  const bot = useJobBot()(job), who = bot ? nameOf(bot) : t("panelsB.wf.theBot");
  const { data: runs } = useLoad(() => listScheduledJobRuns(spaceId, job.id, session, 20), [spaceId, job.id, job.last_run_at]);
  const last = runs?.find((run) => run.outcome_status !== "skipped"), word = last && runWord(last);
  const counted = runs?.filter((run) => run.outcome_status !== "skipped") ?? [];
  const actions = job.approved_actions ?? [];
  return (
    <div style={{ padding: "26px 16px", borderRadius: 18, background: "radial-gradient(var(--rule) 1px, transparent 1.2px) 0 0 / 18px 18px, var(--soft)", display: "flex", flexDirection: "column", alignItems: "center" }}>
      <ol aria-label={t("panelsB.wf.stepsOf", { name: job.name })} style={{ listStyle: "none", margin: 0, padding: 0, width: "100%", maxWidth: 380 }}>
        <Node lead={<Icon name="clock" />} title={cap(whenWords(job.cron_expression))} sub={!job.enabled ? t("panelsB.wf.paused") : job.next_run_at ? t("panelsB.wf.next", { when: whenNext(job.next_run_at) }) : undefined} first />
        <Node lead={<Face bot={bot} name={job.name} size={26} />} title={job.goal?.trim() || t("panelsB.wf.usual")} sub={<>{who}{word && <span style={{ color: word.color }}>, {word.text.toLowerCase()} {ago(last!.fired_at)}</span>}</>} />
        {actions.map((action) => <Node key={action} lead={<Icon name="check" />} title={action} sub={t("panelsB.wf.without")} />)}
        <Node lead={<Icon name="shield" />} title={actions.length ? t("panelsB.wf.asksElse") : t("panelsB.wf.asksActs")} sub={job.max_run_credits ? t("panelsB.wf.upTo", { credits: job.max_run_credits }) : undefined} />
      </ol>
      {counted.length > 0 && <span className="n-grey n-small" style={{ marginTop: 14 }}>{t("panelsB.wf.went", { good: counted.filter(runGood).length, total: counted.length })}{bot?.daily_spend_cap_credits ? `. ${t("panelsB.wf.cap", { who, credits: bot.daily_spend_cap_credits })}` : ""}</span>}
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
