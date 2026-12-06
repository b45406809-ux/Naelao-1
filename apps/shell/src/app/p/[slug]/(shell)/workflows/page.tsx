"use client";

// Sidebar → Workflows, rebuilt from the Live plan board.
//
// "Describe a workflow" turns one sentence into a real scheduled job for the chosen bot (the same
// goal-based job the Routines editor creates, with no actions granted and no spend). The featured
// card draws the selected workflow's real shape: its schedule, the bot that runs it, the actions it
// may take without asking, and its spend ceiling. "All workflows" lists every job the caller can
// see across bots, with a real on/off switch. The step-by-step builder (WorkflowPlanComposer) opens
// from "Build step by step", and the full Routines editor stays under "More".

import * as React from "react";
import Link from "next/link";
import { useProduct } from "@/lib/product-context";
import { useSessionCredentials } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import {
  listProjects,
  listScheduledJobs,
  listScheduledJobRuns,
  createScheduledJob,
  toggleScheduledJob,
  type Project,
  type ScheduledJob,
  type ScheduledJobRun,
} from "@/lib/api";
import { AssistantSidePanelBody } from "@/components/AssistantSidePanels";
import { WorkflowPlanComposer } from "@/components/WorkflowPlanComposer";
import { describeWorkflowError } from "@/lib/workflow-error-message";
import { LiveBotAvatar, LivePage, LivePageHeader, liveTime } from "@/components/live/LivePage";
import { botColor } from "@/lib/bot-color";
import "@/app/live-content.css";

const WHEN_PRESETS: ReadonlyArray<{ cron: string; label: string }> = [
  { cron: "0 7 * * 1-5", label: "Every weekday at 07:00" },
  { cron: "0 9 * * *", label: "Every day at 09:00" },
  { cron: "0 9 * * 1", label: "Every Monday at 09:00" },
  { cron: "0 * * * *", label: "Every hour" },
];

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function describeCron(expr: string): string {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return `Schedule ${expr}`;
  const [min, hour, dom, mon, dow] = parts as [string, string, string, string, string];
  const everyMin = /^\*\/(\d+)$/.exec(min);
  if (everyMin && hour === "*" && dom === "*" && mon === "*" && dow === "*") return `Every ${everyMin[1]} minutes`;
  if (/^\d+$/.test(min) && hour === "*" && dom === "*" && mon === "*" && dow === "*") return "Every hour";
  if (!/^\d+$/.test(min) || !/^\d+$/.test(hour) || mon !== "*") return `Schedule ${expr}`;
  const at = `${hour.padStart(2, "0")}:${min.padStart(2, "0")}`;
  if (dom === "*" && dow === "*") return `Every day ${at}`;
  if (dom === "*" && dow === "1-5") return `Every weekday ${at}`;
  if (dom === "*" && /^\d$/.test(dow)) return `Every ${DAYS[Number(dow) % 7]} ${at}`;
  if (/^\d+$/.test(dom) && dow === "*") return `Day ${dom} of each month ${at}`;
  return `Schedule ${expr}`;
}

function nameFromSentence(sentence: string): string {
  const clean = sentence.trim().replace(/\s+/g, " ").replace(/[.!?]+$/, "");
  const short = clean.length > 60 ? `${clean.slice(0, 57).trimEnd()}…` : clean;
  return short.charAt(0).toUpperCase() + short.slice(1);
}

export default function WorkflowsPage() {
  const product = useProduct();
  const { activeSpaceId } = useActiveSpace();
  const session = useSessionCredentials();
  const [projects, setProjects] = React.useState<Project[]>([]);
  const [projectId, setProjectId] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [retry, setRetry] = React.useState(0);

  const [jobs, setJobs] = React.useState<ScheduledJob[]>([]);
  const [jobsError, setJobsError] = React.useState<string | null>(null);
  const [selectedJobId, setSelectedJobId] = React.useState<string | null>(null);
  const [runs, setRuns] = React.useState<ScheduledJobRun[] | null>(null);
  const [togglingId, setTogglingId] = React.useState<string | null>(null);

  const [sentence, setSentence] = React.useState("");
  const [when, setWhen] = React.useState(WHEN_PRESETS[0]!.cron);
  const [creating, setCreating] = React.useState(false);
  const [createError, setCreateError] = React.useState<string | null>(null);
  const [builderOpen, setBuilderOpen] = React.useState(false);

  React.useEffect(() => {
    if (!session) return;
    let live = true;
    setLoading(true); setError(null); setProjects([]); setProjectId("");
    listProjects(activeSpaceId, session).then(items => {
      if (!live) return;
      const active = items.filter(p => p.status !== "archived");
      setProjects(active); setProjectId(active[0]?.id ?? "");
    }).catch(cause => { if (live) setError(describeWorkflowError(cause, "Couldn't load projects.")); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [activeSpaceId, session, retry]);

  const loadJobs = React.useCallback(async () => {
    if (!session) return;
    try {
      const all = await listScheduledJobs(activeSpaceId, session, { projectId: null, visibleProjects: true });
      setJobs(all);
      setJobsError(null);
      setSelectedJobId(current => (current && all.some(j => j.id === current) ? current : all.find(j => j.enabled)?.id ?? all[0]?.id ?? null));
    } catch (cause) {
      setJobsError(describeWorkflowError(cause, "Couldn't load workflows."));
    }
  }, [activeSpaceId, session]);

  React.useEffect(() => { void loadJobs(); }, [loadJobs, retry]);

  React.useEffect(() => {
    if (!session || !selectedJobId) { setRuns(null); return; }
    let live = true;
    setRuns(null);
    listScheduledJobRuns(activeSpaceId, selectedJobId, session, 20)
      .then(items => { if (live) setRuns(items); })
      .catch(() => { if (live) setRuns(null); });
    return () => { live = false; };
  }, [activeSpaceId, session, selectedJobId]);

  const selected = projects.find(p => p.id === projectId);
  const projectById = React.useMemo(() => new Map(projects.map(p => [p.id, p])), [projects]);
  const featured = jobs.find(j => j.id === selectedJobId) ?? null;

  function describeWorkflow() {
    const box = document.getElementById("lc-wf-sentence");
    box?.scrollIntoView({ behavior: "smooth", block: "center" });
    (box as HTMLInputElement | null)?.focus({ preventScroll: true });
  }

  function buildStepByStep() {
    setBuilderOpen(true);
    requestAnimationFrame(() => {
      const input = document.getElementById("workflow-plan-name");
      input?.scrollIntoView({ behavior: "smooth", block: "center" });
      (input as HTMLInputElement | null)?.focus({ preventScroll: true });
    });
  }

  async function createFromSentence(event: React.FormEvent) {
    event.preventDefault();
    if (!session || !selected || !sentence.trim()) return;
    setCreating(true);
    setCreateError(null);
    try {
      const job = await createScheduledJob(activeSpaceId, session, {
        name: nameFromSentence(sentence),
        cron_expression: when,
        goal: sentence.trim(),
        project_id: selected.id,
        approved_actions: [],
        max_run_credits: 0,
      });
      setSentence("");
      await loadJobs();
      setSelectedJobId(job.id);
    } catch (cause) {
      setCreateError(describeWorkflowError(cause, "Couldn't create that workflow."));
    } finally {
      setCreating(false);
    }
  }

  async function toggle(job: ScheduledJob) {
    if (!session) return;
    setTogglingId(job.id);
    try {
      await toggleScheduledJob(activeSpaceId, job.id, session, !job.enabled);
      setJobs(current => current.map(j => (j.id === job.id ? { ...j, enabled: job.enabled ? 0 : 1 } : j)));
    } catch (cause) {
      setJobsError(describeWorkflowError(cause, "Couldn't change that workflow."));
    } finally {
      setTogglingId(null);
    }
  }

  const failedRuns = runs?.filter(r => r.outcome_status === "failed" || (!r.ok && r.outcome_status !== "skipped")).length ?? 0;

  return <LivePage className="lc-page">
    <LivePageHeader
      title="Workflows"
      sub="Chains of bot work that run on their own"
      actions={selected && session ? <button type="button" className="lc-pill-btn lc-dark" onClick={describeWorkflow}><PlusIcon />Describe a workflow</button> : null}
    />
    {loading ? <p role="status" className="lc-empty">Loading projects…</p>
      : error ? <div role="alert" className="lc-alert"><p style={{ margin: 0 }}>{error}</p><button type="button" className="lc-pill-btn lc-sm" onClick={() => setRetry(value => value + 1)}>Retry</button></div>
      : !projects.length ? <section className="lc-card">
        <div className="lc-card-head"><strong>Create a project to automate your work</strong></div>
        <p className="lc-card-note">Each workflow belongs to a project, with its own files and access permissions.</p>
        <Link className="lc-pill-btn lc-dark" href={`/p/${product.slug}/projects/all`}>Choose a project template</Link>
      </section>
      : <>
        <form className="lc-card lc-wf-new" onSubmit={createFromSentence} aria-label="Describe a workflow">
          <div className="lc-card-head">
            <strong>Describe a workflow</strong>
            <span className="lc-end lc-muted">One sentence is enough</span>
          </div>
          <label className="lc-ask">
            <span className="lc-sr">What should happen</span>
            <input
              id="lc-wf-sentence"
              type="text"
              placeholder="e.g. every weekday morning, summarise new tenders and flag the ones worth quoting"
              value={sentence}
              onChange={event => setSentence(event.target.value)}
              maxLength={2000}
            />
          </label>
          <div className="lc-wf-new-row">
            <select className="lc-select" aria-label="Which bot runs it" value={projectId} onChange={event => setProjectId(event.target.value)}>
              {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
            <select className="lc-select" aria-label="When it runs" value={when} onChange={event => setWhen(event.target.value)}>
              {WHEN_PRESETS.map(preset => <option key={preset.cron} value={preset.cron}>{preset.label}</option>)}
            </select>
            <button type="submit" className="lc-pill-btn lc-dark lc-sm" disabled={creating || !sentence.trim() || !selected}>{creating ? "Creating…" : "Create workflow"}</button>
            <button type="button" className="lc-pill-btn lc-sm" onClick={buildStepByStep}>Build step by step</button>
          </div>
          <p className="lc-card-note">It starts with no actions granted and no spend. Grant actions and a spend ceiling under More → Routines.</p>
          {createError ? <p role="alert" className="lc-alert">{createError}</p> : null}
        </form>

        {builderOpen && selected && session ? <section className="lc-card" aria-label="Build a workflow step by step" key={`${activeSpaceId}:${selected.id}`}>
          <div className="lc-card-head">
            <strong>Build step by step</strong>
            <span className="lc-end lc-muted">Steps run in order inside {selected.name}</span>
            <button type="button" className="lc-link-btn" onClick={() => setBuilderOpen(false)}>Close</button>
          </div>
          <WorkflowPlanComposer spaceId={activeSpaceId} projectId={selected.id} session={session} />
        </section> : null}

        {featured ? <section className="lc-card" aria-label="Selected workflow">
          <div className="lc-card-head">
            <strong>{featured.name}</strong>
            <span className={featured.enabled ? "lc-chip lc-chip-good" : "lc-chip"}>{featured.enabled ? "● On" : "Paused"}</span>
            <span className="lc-end lc-muted">
              {runs === null ? "No run history yet" : runs.length === 0 ? "Hasn't run yet" : `Last ${runs.length} run${runs.length === 1 ? "" : "s"} · ${failedRuns} failed`}
            </span>
          </div>
          <FlowDiagram job={featured} bot={featured.project_id ? projectById.get(featured.project_id) ?? null : null} />
        </section> : null}

        <section className="lc-card" aria-label="All workflows">
          <div className="lc-card-head"><strong>All workflows</strong></div>
          {jobsError ? <p role="alert" className="lc-alert">{jobsError}</p> : null}
          {jobs.length === 0 ? <p className="lc-empty">No workflows yet. Describe one above and it shows up here.</p> : jobs.map(job => {
            const bot = job.project_id ? projectById.get(job.project_id) : undefined;
            return <div key={job.id} className={`lc-wf-row${job.id === selectedJobId ? " is-active" : ""}`}>
              <label className="lc-switch">
                <input type="checkbox" checked={Boolean(job.enabled)} disabled={togglingId === job.id} onChange={() => void toggle(job)} aria-label={`${job.enabled ? "Pause" : "Turn on"} ${job.name}`} />
                <span aria-hidden="true" />
              </label>
              <button type="button" className="lc-wf-main" onClick={() => setSelectedJobId(job.id)} aria-pressed={job.id === selectedJobId}>
                <strong>{job.name}</strong>
                <span>{describeCron(job.cron_expression)}{job.consecutive_failures > 0 ? ` · ${job.consecutive_failures} failed in a row` : ""}</span>
              </button>
              {bot ? <LiveBotAvatar id={bot.id} name={bot.name} size={20} /> : <span className="lc-chip">Assistant</span>}
              <span className="lc-wf-when">{!job.enabled ? "Paused" : job.last_run_at ? `Ran ${liveTime(job.last_run_at)}` : "Not run yet"}</span>
            </div>;
          })}
        </section>

        <details className="lp-more">
          <summary>More <span>Routines editor, run history and per-project settings</span></summary>
          <div className="lc-more-body">
            <div className="lc-toolbar">
              <label htmlFor="workflow-project" className="lc-label">Project</label>
              <select id="workflow-project" className="lc-select" value={projectId} onChange={event => setProjectId(event.target.value)}>
                {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
              </select>
            </div>
            {selected && session ? <section className="lc-card" key={`${activeSpaceId}:${selected.id}:crons`}>
              <div className="lc-card-head"><strong>Routines</strong><span className="lc-end lc-muted">Edit, delete, grant actions and see run history</span></div>
              <AssistantSidePanelBody tab="crons" spaceId={activeSpaceId} projectId={selected.id} session={session} isChildSpace={activeSpaceId !== product.space_id} />
            </section> : null}
          </div>
        </details>
      </>}
  </LivePage>;
}

function FlowDiagram({ job, bot }: { job: ScheduledJob; bot: Project | null }) {
  const color = bot ? botColor(bot.id).hex : "#5F636B";
  const actions = job.approved_actions ?? [];
  const shown = actions.slice(0, 3);
  const nodes: Array<{ key: string; title: React.ReactNode; sub: string; color: string }> = [
    { key: "trigger", title: <><ClockIcon /><strong>{describeCron(job.cron_expression)}</strong></>, sub: `Trigger · schedule${job.quiet_hours_start && job.quiet_hours_end ? ` · quiet ${job.quiet_hours_start}–${job.quiet_hours_end}` : ""}`, color: "#5F636B" },
    { key: "bot", title: <>{bot ? <LiveBotAvatar id={bot.id} name={bot.name} size={18} /> : null}<strong>{bot ? `${bot.name}: does the work` : "Assistant does the work"}</strong></>, sub: job.goal ? job.goal : "Runs its routine", color },
    ...shown.map(action => ({ key: `a:${action}`, title: <strong>{action}</strong>, sub: "Allowed without asking", color })),
  ];
  if (actions.length > shown.length) nodes.push({ key: "more", title: <strong>+{actions.length - shown.length} more actions</strong>, sub: "Allowed without asking", color });
  nodes.push(
    actions.length === 0
      ? { key: "ask", title: <strong>Asks before acting</strong>, sub: "No actions granted yet", color: "#A8470F" }
      : { key: "cap", title: <strong>Spend ceiling</strong>, sub: `Up to ${job.max_run_credits ?? 0} credits a run`, color: "#A8470F" },
  );
  return <div className="lc-flow" role="list" aria-label={`Steps of ${job.name}`}>
    {nodes.map((node, index) => <React.Fragment key={node.key}>
      {index > 0 ? <span className="lc-flow-link" aria-hidden="true" /> : null}
      <div className="lc-flow-node" role="listitem" style={{ borderTopColor: node.color }}>
        <span>{node.title}</span>
        <span>{node.sub}</span>
      </div>
    </React.Fragment>)}
    {job.goal ? <span className="lc-flow-note">Built from: “{job.goal}”</span> : null}
    {job.last_error ? <span className="lc-flow-note">Last error: {job.last_error}</span> : null}
  </div>;
}

function PlusIcon() {
  return <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M7 2v10M2 7h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>;
}

function ClockIcon() {
  return <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" style={{ flex: "none" }}><g fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"><circle cx="8" cy="8" r="6" /><path d="M8 4.5V8l2.5 1.5" /></g></svg>;
}
