"use client";

// Sidebar → Workflows, laid out on the V1 "Project" board (owner request 2026-12-06: "the projects
// page … but as workflows"). One workflow (a scheduled job) is open at a time: breadcrumb and title,
// an ask pill that opens a chat with the workflow's bot, Pause (the job's real on/off switch) and
// Share (copies this page's link). Tabs: Plan (default: the step graph plus Chats, Knowledge and
// Spend cards), Overview (describe a new workflow, the step-by-step builder and every workflow),
// Chats, Bots, Knowledge, Spend (run history), Channels and Settings (the full Routines editor).
//
// Everything shown is real: the graph is drawn from the job itself (schedule, the bot doing the
// goal, the actions it may take without asking, its spend ceiling) and coloured by its latest run.
// "Run from here" starts the workflow now through the same dispatch path as a scheduled tick
// (owner/admin or the workflow's creator); run history and the plan refresh as the run lands.

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Toast, useToast } from "@naelao/ui";
import { useProduct } from "@/lib/product-context";
import { useSessionCredentials } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import {
  createScheduledJob,
  createThread,
  listKbDocuments,
  listProjects,
  listScheduledJobRuns,
  listScheduledJobs,
  listThreads,
  runScheduledJobNow,
  toggleScheduledJob,
  type KbDocument,
  type Project,
  type ScheduledJob,
  type ScheduledJobRun,
  type ThreadSummary,
} from "@/lib/api";
import { AssistantSidePanelBody } from "@/components/AssistantSidePanels";
import { WorkflowPlanComposer } from "@/components/WorkflowPlanComposer";
import { describeWorkflowError } from "@/lib/workflow-error-message";
import { LiveBotAvatar, liveTime } from "@/components/live/LivePage";
import { botChatHref, botHref } from "@/lib/bot-routes";
import { botColor } from "@/lib/bot-color";
import { tierForChatKind } from "@/lib/chat-kinds";
import "@/app/live-flows.css";

const WHEN_PRESETS: ReadonlyArray<{ cron: string; label: string }> = [
  { cron: "0 7 * * 1-5", label: "Every weekday at 07:00" },
  { cron: "0 9 * * *", label: "Every day at 09:00" },
  { cron: "0 9 * * 1", label: "Every Monday at 09:00" },
  { cron: "0 * * * *", label: "Every hour" },
];

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

type Tab = "overview" | "plan" | "chats" | "bots" | "knowledge" | "spend" | "channels" | "settings";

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

function runOk(run: ScheduledJobRun): boolean {
  return run.outcome_status === "completed" || run.outcome_status === "reconciled_completed" || run.outcome_status === "reconciled_no_effect";
}
function runFailed(run: ScheduledJobRun): boolean {
  return run.outcome_status === "failed" || run.outcome_status === "outcome_unknown";
}
function runLabel(run: ScheduledJobRun): string {
  const label = outcomeLabel(run);
  return run.requested_by_user_id ? `${label} · started by hand` : label;
}

function outcomeLabel(run: ScheduledJobRun): string {
  switch (run.outcome_status) {
    case "completed": return "Done";
    case "reconciled_completed": return "Done (checked later)";
    case "reconciled_no_effect": return "No change needed";
    case "failed": return "Failed";
    case "skipped": return run.skipped_busy ? "Skipped · bot was busy" : "Skipped";
    case "outcome_unknown": return "Outcome unknown · check it";
  }
}

function kindLabel(doc: KbDocument): string {
  if (doc.source_adapter === "website" || doc.content_type === "url") return "WEB";
  if (doc.content_type === "xlsx") return "SHEET";
  if (doc.content_type === "pptx") return "SLIDES";
  if (doc.content_type === "pdf") return "PDF";
  if (doc.content_type === "code") return "CODE";
  if (doc.content_type === "image") return "IMG";
  return "DOC";
}

export default function WorkflowsPage() {
  const product = useProduct();
  const router = useRouter();
  const { activeSpaceId } = useActiveSpace();
  const session = useSessionCredentials();
  const { toast, show } = useToast();

  const [projects, setProjects] = React.useState<Project[]>([]);
  const [projectId, setProjectId] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [retry, setRetry] = React.useState(0);

  const [jobs, setJobs] = React.useState<ScheduledJob[]>([]);
  const [jobsLoaded, setJobsLoaded] = React.useState(false);
  const [jobsError, setJobsError] = React.useState<string | null>(null);
  const [selectedJobId, setSelectedJobId] = React.useState<string | null>(null);
  const [runs, setRuns] = React.useState<ScheduledJobRun[] | null>(null);
  const [togglingId, setTogglingId] = React.useState<string | null>(null);
  const [runNow, setRunNow] = React.useState<{ jobId: string; state: RunNowState; message: string } | null>(null);
  // One click = one client request id, kept until the click resolves so a retried request can
  // never start a second run.
  const runRequest = React.useRef<{ jobId: string; id: string } | null>(null);
  const [tab, setTab] = React.useState<Tab>("plan");

  const [threads, setThreads] = React.useState<ThreadSummary[] | null>(null);
  const [docs, setDocs] = React.useState<KbDocument[] | null>(null);
  const [ask, setAsk] = React.useState("");
  const [asking, setAsking] = React.useState(false);
  const [startingChat, setStartingChat] = React.useState(false);

  const [sentence, setSentence] = React.useState("");
  const [when, setWhen] = React.useState(WHEN_PRESETS[0]!.cron);
  const [creating, setCreating] = React.useState(false);
  const [createError, setCreateError] = React.useState<string | null>(null);
  const [builderOpen, setBuilderOpen] = React.useState(false);

  // ?workflow=<id> (from Share) opens that workflow.
  const requestedJob = React.useRef<string | null>(null);
  React.useEffect(() => {
    requestedJob.current = new URLSearchParams(window.location.search).get("workflow");
  }, []);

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
      setSelectedJobId(current => {
        const wanted = requestedJob.current;
        if (wanted && all.some(j => j.id === wanted)) { requestedJob.current = null; return wanted; }
        return current && all.some(j => j.id === current) ? current : all.find(j => j.enabled)?.id ?? all[0]?.id ?? null;
      });
    } catch (cause) {
      setJobsError(describeWorkflowError(cause, "Couldn't load workflows."));
    } finally {
      setJobsLoaded(true);
    }
  }, [activeSpaceId, session]);

  React.useEffect(() => { void loadJobs(); }, [loadJobs, retry]);

  React.useEffect(() => {
    if (!session || !selectedJobId) { setRuns(null); return; }
    let live = true;
    setRuns(null);
    listScheduledJobRuns(activeSpaceId, selectedJobId, session, 20)
      .then(items => { if (live) setRuns(items); })
      .catch(() => { if (live) setRuns([]); });
    return () => { live = false; };
  }, [activeSpaceId, session, selectedJobId]);

  // While a by-hand run is queued, re-read run history (and the job, for last run and errors)
  // a few times until the run shows up. No new run appearing is reported, not invented.
  React.useEffect(() => {
    if (!session || runNow?.state !== "queued" || runNow.jobId !== selectedJobId) return;
    let live = true, attempts = 0;
    const startedAt = Date.now() - 5_000;
    const tick = async () => {
      attempts += 1;
      const items = await listScheduledJobRuns(activeSpaceId, runNow.jobId, session, 20).catch(() => null);
      if (!live) return;
      if (items) setRuns(items);
      const landed = items?.some(run => run.fired_at >= startedAt);
      if (landed) {
        void loadJobs();
        setRunNow(null);
        show("The run finished. Its result is in the plan and run history.");
      } else if (attempts >= 12) {
        setRunNow({ jobId: runNow.jobId, state: "slow", message: "Still running. Check run history in a minute." });
        return;
      } else timer = setTimeout(() => void tick(), 5_000);
    };
    let timer = setTimeout(() => void tick(), 3_000);
    return () => { live = false; clearTimeout(timer); };
  }, [activeSpaceId, session, selectedJobId, runNow, loadJobs, show]);

  async function startRun(job: ScheduledJob) {
    if (!session || runNow?.state === "starting") return;
    if (runRequest.current?.jobId !== job.id) runRequest.current = { jobId: job.id, id: crypto.randomUUID().replace(/-/g, "") };
    setRunNow({ jobId: job.id, state: "starting", message: "Starting…" });
    try {
      const result = await runScheduledJobNow(activeSpaceId, job.id, session, runRequest.current.id);
      runRequest.current = null;
      if (result.status === "queued") {
        setRunNow({ jobId: job.id, state: "queued", message: "Running now. Results appear here when it finishes." });
      } else {
        setRunNow(null);
        const items = await listScheduledJobRuns(activeSpaceId, job.id, session, 20).catch(() => null);
        if (items) setRuns(items);
        void loadJobs();
      }
    } catch (cause) {
      // A refusal (already running, paused, not allowed) is final for this click; a network
      // failure keeps the same request id so pressing again cannot start a second run.
      if (!(cause instanceof Error && "status" in cause && (cause as { status: number }).status === 0)) runRequest.current = null;
      setRunNow({ jobId: job.id, state: "error", message: describeWorkflowError(cause, "Couldn't start the run.") });
    }
  }

  const projectById = React.useMemo(() => new Map(projects.map(p => [p.id, p])), [projects]);
  const featured = jobs.find(j => j.id === selectedJobId) ?? null;
  const bot = featured?.project_id ? projectById.get(featured.project_id) ?? null : null;
  const selectedProject = projects.find(p => p.id === projectId);

  // The workflow's bot: its chats and its knowledge.
  React.useEffect(() => {
    if (!session || !bot) { setThreads(bot ? null : []); setDocs(bot ? null : []); return; }
    let live = true;
    setThreads(null); setDocs(null);
    listThreads(activeSpaceId, session, { projectId: bot.id })
      .then(items => { if (live) setThreads(items.filter(t => !t.parent_thread_id && !t.system_internal).sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime())); })
      .catch(() => { if (live) setThreads([]); });
    listKbDocuments(activeSpaceId, session, bot.id)
      .then(items => { if (live) setDocs(items.filter(d => d.status !== "deleting")); })
      .catch(() => { if (live) setDocs([]); });
    return () => { live = false; };
  }, [activeSpaceId, session, bot]);

  async function toggle(job: ScheduledJob) {
    if (!session) return;
    setTogglingId(job.id);
    try {
      await toggleScheduledJob(activeSpaceId, job.id, session, !job.enabled);
      setJobs(current => current.map(j => (j.id === job.id ? { ...j, enabled: job.enabled ? 0 : 1 } : j)));
    } catch (cause) {
      show(describeWorkflowError(cause, "Couldn't change that workflow."));
    } finally {
      setTogglingId(null);
    }
  }

  async function share() {
    if (!featured) return;
    const url = `${window.location.origin}${window.location.pathname}?workflow=${encodeURIComponent(featured.id)}`;
    try {
      await navigator.clipboard.writeText(url);
      show("Link copied. People with access to this Space can open it.");
    } catch {
      show(url);
    }
  }

  async function openChat(firstMessage?: string) {
    if (!session || !bot) return;
    const text = firstMessage?.trim();
    text ? setAsking(true) : setStartingChat(true);
    try {
      const created = await createThread(activeSpaceId, session, {
        project_id: bot.id,
        ...(text ? { title: `About ${featured?.name ?? "a workflow"}` } : {}),
        thread_tier: tierForChatKind("owner"),
      });
      router.push(botChatHref(product.slug, bot.id, created.id, text ? { q: text } : undefined));
    } catch (cause) {
      show(describeWorkflowError(cause, "Couldn't open a chat."));
      setAsking(false); setStartingChat(false);
    }
  }

  async function createFromSentence(event: React.FormEvent) {
    event.preventDefault();
    if (!session || !selectedProject || !sentence.trim()) return;
    setCreating(true);
    setCreateError(null);
    try {
      const job = await createScheduledJob(activeSpaceId, session, {
        name: nameFromSentence(sentence),
        cron_expression: when,
        goal: sentence.trim(),
        project_id: selectedProject.id,
        approved_actions: [],
        max_run_credits: 0,
      });
      setSentence("");
      await loadJobs();
      setSelectedJobId(job.id);
      setTab("plan");
    } catch (cause) {
      setCreateError(describeWorkflowError(cause, "Couldn't create that workflow."));
    } finally {
      setCreating(false);
    }
  }

  function describeNew() {
    setTab("overview");
    requestAnimationFrame(() => {
      const box = document.getElementById("lwf-sentence") as HTMLInputElement | null;
      box?.scrollIntoView({ behavior: "smooth", block: "center" });
      box?.focus({ preventScroll: true });
    });
  }

  const okRuns = runs?.filter(runOk).length ?? 0;
  const counted = runs?.filter(r => r.outcome_status !== "skipped").length ?? 0;
  const chatCount = threads?.length ?? 0;
  const docCount = docs?.length ?? 0;
  const tabs: Array<{ key: Tab; label: string }> = [
    { key: "overview", label: "Overview" },
    { key: "plan", label: "Plan" },
    { key: "chats", label: threads ? `Chats ${chatCount}` : "Chats" },
    { key: "bots", label: `Bots ${bot ? 1 : 0}` },
    { key: "knowledge", label: docs ? `Knowledge ${docCount}` : "Knowledge" },
    { key: "spend", label: "Spend" },
    { key: "channels", label: "Channels" },
    { key: "settings", label: "Settings" },
  ];
  const settingsProject = bot ?? selectedProject ?? null;

  const header = (
    <header className="lwf-head">
      <div className="lwf-eyebrow">Workflows{featured ? ` › ${featured.name}` : ""}</div>
      <h1>{featured?.name ?? "Workflows"}</h1>
      <div className="lwf-head-end">
        {featured && bot ? (
          <form className="lwf-ask" onSubmit={event => { event.preventDefault(); void openChat(ask); }}>
            <SparkIcon />
            <label htmlFor="lwf-ask" className="lwf-sr">Ask {bot.name} about this workflow</label>
            <input id="lwf-ask" type="text" placeholder="Ask about this workflow…" value={ask} onChange={event => setAsk(event.target.value)} maxLength={2000} />
            <button type="submit" className="lwf-ask-go" aria-label="Ask" disabled={!ask.trim() || asking}><ArrowUpIcon /></button>
          </form>
        ) : null}
        {featured ? (
          <>
            <button type="button" className="lwf-btn" disabled={togglingId === featured.id} onClick={() => void toggle(featured)}>
              {featured.enabled ? <PauseIcon /> : <PlayIcon />}
              {featured.enabled ? "Pause" : "Turn on"}
            </button>
            <button type="button" className="lwf-btn" onClick={() => void share()}>Share</button>
          </>
        ) : selectedProject && session ? (
          <button type="button" className="lwf-btn lwf-btn-dark" onClick={describeNew}><PlusIcon />New workflow</button>
        ) : null}
      </div>
    </header>
  );

  const overview = (
    <>
      <form className="lwf-card lwf-describe" onSubmit={createFromSentence} aria-label="Describe a workflow">
        <div className="lwf-card-head">
          <h2>Describe a workflow</h2>
          <span className="lwf-card-end lwf-note">One sentence is enough</span>
        </div>
        <label htmlFor="lwf-sentence" className="lwf-sr">What should happen</label>
        <input
          id="lwf-sentence"
          type="text"
          placeholder="e.g. every weekday morning, summarise new tenders and flag the ones worth quoting"
          value={sentence}
          onChange={event => setSentence(event.target.value)}
          maxLength={2000}
        />
        <div className="lwf-describe-row">
          <select className="lwf-select" aria-label="Which bot runs it" value={projectId} onChange={event => setProjectId(event.target.value)}>
            {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
          <select className="lwf-select" aria-label="When it runs" value={when} onChange={event => setWhen(event.target.value)}>
            {WHEN_PRESETS.map(preset => <option key={preset.cron} value={preset.cron}>{preset.label}</option>)}
          </select>
          <button type="submit" className="lwf-btn lwf-btn-dark lwf-btn-sm" disabled={creating || !sentence.trim() || !selectedProject}>{creating ? "Creating…" : "Create workflow"}</button>
          <button type="button" className="lwf-btn lwf-btn-sm" onClick={() => setBuilderOpen(true)}>Build step by step</button>
        </div>
        <p className="lwf-note" style={{ marginTop: 10 }}>It starts with no actions granted and no spend. Grant actions and a spend ceiling under Settings.</p>
        {createError ? <p role="alert" className="lwf-alert" style={{ marginTop: 10 }}>{createError}</p> : null}
      </form>

      {builderOpen && selectedProject && session ? (
        <section className="lwf-card" aria-label="Build a workflow step by step" key={`${activeSpaceId}:${selectedProject.id}`}>
          <div className="lwf-card-head">
            <h2>Build step by step</h2>
            <span className="lwf-card-end">
              <span className="lwf-note">Steps run in order inside {selectedProject.name}</span>
              <button type="button" className="lwf-btn lwf-btn-sm" onClick={() => setBuilderOpen(false)}>Close</button>
            </span>
          </div>
          <WorkflowPlanComposer spaceId={activeSpaceId} projectId={selectedProject.id} session={session} />
        </section>
      ) : null}

      <section className="lwf-card" aria-label="All workflows">
        <div className="lwf-card-head"><h2>All workflows</h2><span className="lwf-card-end lwf-note">{jobs.length} in this Space</span></div>
        {jobsError ? <p role="alert" className="lwf-alert">{jobsError}</p> : null}
        {jobs.length === 0 ? <p className="lwf-empty">No workflows yet. Describe one above and it shows up here.</p> : jobs.map(job => {
          const jobBot = job.project_id ? projectById.get(job.project_id) : undefined;
          return (
            <div key={job.id} className="lwf-wf-row">
              <label className="lwf-switch">
                <input type="checkbox" checked={Boolean(job.enabled)} disabled={togglingId === job.id} onChange={() => void toggle(job)} aria-label={`${job.enabled ? "Pause" : "Turn on"} ${job.name}`} />
                <span aria-hidden="true" />
              </label>
              <button type="button" className="lwf-wf-main" onClick={() => { setSelectedJobId(job.id); setTab("plan"); }}>
                <strong>{job.name}</strong>
                <span>{describeCron(job.cron_expression)}{job.consecutive_failures > 0 ? ` · ${job.consecutive_failures} failed in a row` : ""}</span>
              </button>
              {jobBot ? <LiveBotAvatar id={jobBot.id} name={jobBot.name} size={20} /> : <span className="lwf-note">Assistant</span>}
              <span className="lwf-item-time">{!job.enabled ? "Paused" : job.last_run_at ? `Ran ${liveTime(job.last_run_at)}` : "Not run yet"}</span>
            </div>
          );
        })}
      </section>
    </>
  );

  const chatsCard = (limit: number) => (
    <section className="lwf-card" aria-label="Chats">
      <div className="lwf-card-head">
        <h2>Chats</h2>
        {bot ? <span className="lwf-card-end"><button type="button" className="lwf-btn lwf-btn-sm" disabled={startingChat} onClick={() => void openChat()}><PlusIcon />{startingChat ? "Opening…" : "New chat"}</button></span> : null}
      </div>
      {!bot ? <p className="lwf-empty">This workflow runs on the assistant, which has no chat list here.</p>
        : threads === null ? <p className="lwf-empty" role="status">Loading chats…</p>
        : threads.length === 0 ? <p className="lwf-empty">No chats with {bot.name} yet.</p>
        : <div className="lwf-list">
          {threads.slice(0, limit).map(thread => (
            <Link key={thread.id} className="lwf-item" href={botChatHref(product.slug, bot.id, thread.id)}>
              <LiveBotAvatar id={bot.id} name={bot.name} size={22} />
              <span className="lwf-item-text">
                <strong>{thread.title?.trim() || "Untitled chat"}</strong>
                <span>{thread.thread_kind === "group" ? "Group chat" : bot.name}{thread.status && thread.status !== "active" ? ` · ${thread.status}` : ""}</span>
              </span>
              <span className="lwf-item-time">{liveTime(thread.updated_at)}</span>
            </Link>
          ))}
        </div>}
      {bot && threads && threads.length > limit ? <button type="button" className="lwf-btn lwf-btn-sm" style={{ alignSelf: "flex-start", marginTop: 8 }} onClick={() => setTab("chats")}>All {threads.length} chats</button> : null}
    </section>
  );

  const knowledgeCard = (limit: number) => (
    <section className="lwf-card" aria-label="Knowledge and sources">
      <div className="lwf-card-head">
        <h2>Knowledge and sources</h2>
        <span className="lwf-card-end"><Link className="lwf-btn lwf-btn-sm" href={`/p/${product.slug}/knowledge`}><PlusIcon />Add</Link></span>
      </div>
      {!bot ? <p className="lwf-empty">Knowledge belongs to a bot. This workflow runs on the assistant.</p>
        : docs === null ? <p className="lwf-empty" role="status">Loading knowledge…</p>
        : docs.length === 0 ? <p className="lwf-empty">{bot.name} has no documents or sources yet.</p>
        : <div className="lwf-list">
          {docs.slice(0, limit).map(doc => (
            <div key={doc.id} className="lwf-item">
              <span className="lwf-kind" aria-hidden="true">{kindLabel(doc)}</span>
              <span className="lwf-item-text">
                <strong>{doc.title}</strong>
                <span>{doc.source_adapter === "website" ? "Website source" : doc.source_adapter === "connector" ? "From a connected app" : "Uploaded"} · {doc.status === "indexed" ? `${doc.chunk_count} passages` : doc.status.replace(/_/g, " ")}</span>
              </span>
            </div>
          ))}
        </div>}
      {bot && docs && docs.length > limit ? <button type="button" className="lwf-btn lwf-btn-sm" style={{ alignSelf: "flex-start", marginTop: 8 }} onClick={() => setTab("knowledge")}>All {docs.length} sources</button> : null}
    </section>
  );

  const spendCard = featured ? (
    <section className="lwf-card" aria-label="Spend and limits" style={{ ["--lwf-bot" as string]: bot ? botColor(bot.id).hex : "#5b3fc4" }}>
      <div className="lwf-card-head">
        <h2>Spend and limits</h2>
        <span className="lwf-card-end"><button type="button" className="lwf-btn lwf-btn-sm" onClick={() => setTab("settings")}>Change</button></span>
      </div>
      <div className="lwf-meter">
        <div className="lwf-meter-top"><span>Spend ceiling per run</span><strong>{featured.max_run_credits ? `${featured.max_run_credits} credits` : "None granted"}</strong></div>
      </div>
      <div className="lwf-meter">
        <div className="lwf-meter-top"><span>{bot ? `${bot.name}'s daily spend cap` : "Daily spend cap"}</span><strong>{bot?.daily_spend_cap_credits ? `${bot.daily_spend_cap_credits} credits` : "No cap set"}</strong></div>
      </div>
      <div className="lwf-meter">
        <div className="lwf-meter-top"><span>Recent runs that finished</span><strong>{runs === null ? "…" : counted ? `${okRuns} of ${counted}` : "No runs yet"}</strong></div>
        {counted ? <div className="lwf-bar"><span style={{ width: `${Math.round((okRuns / counted) * 100)}%` }} /></div> : null}
      </div>
      <div className="lwf-meter">
        <div className="lwf-meter-top"><span>Actions allowed without asking</span><strong>{featured.approved_actions?.length ?? 0}</strong></div>
      </div>
      <div className="lwf-spacer" />
      <p className="lwf-note">
        {!featured.enabled ? "Paused. It won't run until you turn it back on."
          : featured.next_run_at ? `Next run ${liveTime(featured.next_run_at)} · ${describeCron(featured.cron_expression).toLowerCase()}.`
          : describeCron(featured.cron_expression)}
        {featured.consecutive_failures > 0 ? ` ${featured.consecutive_failures} failed in a row.` : ""}
      </p>
    </section>
  ) : null;

  let body: React.ReactNode;
  if (!featured) body = (
    <>
      {/* No workflow yet: the board's Plan card stays in place, empty, above "New workflow". */}
      <section className="lwf-card" aria-label="Plan">
        <div className="lwf-card-head"><h2>Plan · no steps yet</h2></div>
        <p className="lwf-empty">Describe a workflow below. Its steps, the bots that run them and their state show here.</p>
      </section>
      {overview}
    </>
  );
  else if (tab === "overview") body = overview;
  else if (tab === "plan") body = (
    <>
      <PlanCard job={featured} bot={bot} runs={runs} onEdit={() => setTab("settings")}
        onRun={() => void startRun(featured)} run={runNow?.jobId === featured.id ? runNow : null} />
      <div className="lwf-row3">
        {chatsCard(4)}
        {knowledgeCard(4)}
        {spendCard}
      </div>
    </>
  );
  else if (tab === "chats") body = chatsCard(100);
  else if (tab === "knowledge") body = knowledgeCard(200);
  else if (tab === "bots") body = (
    <section className="lwf-card" aria-label="Bots">
      <div className="lwf-card-head"><h2>Bots on this workflow</h2></div>
      {bot ? (
        <div className="lwf-list">
          <Link className="lwf-item" href={botHref(product.slug, bot.id)}>
            <LiveBotAvatar id={bot.id} name={bot.name} size={30} />
            <span className="lwf-item-text">
              <strong>{bot.name}</strong>
              <span>Does the work{featured.goal ? `: ${featured.goal}` : ""}</span>
            </span>
            <span className="lwf-item-time">Settings →</span>
          </Link>
        </div>
      ) : <p className="lwf-empty">The assistant runs this workflow. It isn't tied to one bot.</p>}
      <p className="lwf-note" style={{ marginTop: 10 }}>A workflow runs on one bot. To use another bot, describe a new workflow for it under Overview.</p>
    </section>
  );
  else if (tab === "spend") body = (
    <>
      {spendCard}
      <section className="lwf-card" aria-label="Run history">
        <div className="lwf-card-head"><h2>Run history</h2><span className="lwf-card-end lwf-note">Last {runs?.length ?? 0}</span></div>
        {runs === null ? <p className="lwf-empty" role="status">Loading runs…</p>
          : runs.length === 0 ? <p className="lwf-empty">It hasn't run yet.</p>
          : <div className="lwf-list">
            {runs.map(run => (
              <div key={run.id} className="lwf-item">
                <span className="lwf-kind" aria-hidden="true" style={runFailed(run) ? { background: "#fbeee6", color: "#a8470f" } : undefined}>{runFailed(run) ? "!" : runOk(run) ? "✓" : "–"}</span>
                <span className="lwf-item-text">
                  <strong>{runLabel(run)}</strong>
                  <span>{run.error ? run.error : run.duration_ms != null ? `Took ${Math.max(1, Math.round(run.duration_ms / 1000))} s` : run.resolution_note ?? ""}</span>
                </span>
                <span className="lwf-item-time">{liveTime(run.fired_at)}</span>
              </div>
            ))}
          </div>}
      </section>
    </>
  );
  else if (tab === "channels") body = (
    <section className="lwf-card" aria-label="Channels">
      <div className="lwf-card-head"><h2>Channels</h2></div>
      <p className="lwf-empty">
        A workflow reaches people through its bot&apos;s channels (WhatsApp, email, website chat and so on).
        {bot ? " Set them on the bot's settings page." : " This workflow runs on the assistant, whose channels are in Space settings."}
      </p>
      <div style={{ marginTop: 12 }}>
        {bot ? <Link className="lwf-btn lwf-btn-sm" href={botHref(product.slug, bot.id)}>Open {bot.name}&apos;s channels</Link>
          : <Link className="lwf-btn lwf-btn-sm" href={`/p/${product.slug}/settings`}>Open Space settings</Link>}
      </div>
    </section>
  );
  else body = settingsProject && session ? (
    <section className="lwf-card" aria-label="Workflow settings" key={`${activeSpaceId}:${settingsProject.id}:crons`}>
      <div className="lwf-card-head"><h2>Settings</h2><span className="lwf-card-end lwf-note">Schedule, goal, actions allowed without asking, spend ceiling and run history</span></div>
      <AssistantSidePanelBody tab="crons" spaceId={activeSpaceId} projectId={settingsProject.id} session={session} isChildSpace={activeSpaceId !== product.space_id} />
    </section>
  ) : <p className="lwf-empty">Settings need a bot.</p>;

  return (
    <div className="lwf-page">
      <div className="lwf-inner">
        {header}
        {loading || (!jobsLoaded && !error) ? <p role="status" className="lwf-empty">Loading workflows…</p>
          : error ? <div role="alert" className="lwf-alert"><span>{error}</span><button type="button" className="lwf-btn lwf-btn-sm" onClick={() => setRetry(value => value + 1)}>Retry</button></div>
          : !projects.length ? (
            <section className="lwf-card">
              <div className="lwf-card-head"><h2>Hire a bot to automate your work</h2></div>
              <p className="lwf-empty">Each workflow runs on a bot, with its own files and access permissions.</p>
              <div style={{ marginTop: 12 }}><Link className="lwf-btn lwf-btn-dark lwf-btn-sm" href={`/p/${product.slug}/projects/all`}>Hire a bot</Link></div>
            </section>
          ) : (
            <>
              {jobs.length > 1 ? (
                <div className="lwf-picker" role="group" aria-label="Workflows">
                  {jobs.map(job => (
                    <button key={job.id} type="button" className="lwf-pick" aria-pressed={job.id === selectedJobId} onClick={() => { setSelectedJobId(job.id); if (tab === "overview") setTab("plan"); }}>
                      <span className={`lwf-pick-dot${job.enabled ? " is-on" : ""}`} aria-hidden="true" />
                      {job.name}
                    </button>
                  ))}
                  <button type="button" className="lwf-pick" onClick={describeNew}><PlusIcon />New</button>
                </div>
              ) : null}
              {featured ? (
                <div className="lwf-tabs">
                  <div className="lwf-tablist" role="tablist" aria-label="Workflow sections">
                    {tabs.map(item => (
                      <button key={item.key} type="button" role="tab" className="lwf-tab" aria-selected={tab === item.key} onClick={() => setTab(item.key)}>{item.label}</button>
                    ))}
                  </div>
                  <div className="lwf-tabs-end">
                    <span>{featured.enabled ? "On" : "Paused"}</span>
                    <span>{describeCron(featured.cron_expression)}</span>
                  </div>
                </div>
              ) : null}
              {body}
            </>
          )}
      </div>
      <Toast toast={toast} />
    </div>
  );
}

type NodeState = "done" | "needs" | "next" | "plain";
type RunNowState = "starting" | "queued" | "slow" | "error";

function PlanCard({ job, bot, runs, onEdit, onRun, run }: {
  job: ScheduledJob; bot: Project | null; runs: ScheduledJobRun[] | null; onEdit: () => void;
  onRun: () => void; run: { state: RunNowState; message: string } | null;
}) {
  const latest = runs?.find(run => run.outcome_status !== "skipped") ?? null;
  const workState: NodeState = !latest ? "next" : runFailed(latest) ? "needs" : runOk(latest) ? "done" : "plain";
  const botName = bot?.name ?? "Assistant";
  const actions = job.approved_actions ?? [];
  const shown = actions.slice(0, 2);
  const nodes: Array<{ key: string; icon: React.ReactNode; title: string; sub: React.ReactNode; state: NodeState }> = [
    {
      key: "trigger",
      icon: <span className="lwf-node-icon"><ClockIcon /></span>,
      title: describeCron(job.cron_expression),
      sub: !job.enabled ? "Paused" : job.next_run_at ? `Schedule · next ${liveTime(job.next_run_at)}` : "Schedule",
      state: job.last_run_at ? "done" : "plain",
    },
    {
      key: "work",
      icon: bot ? <LiveBotAvatar id={bot.id} name={bot.name} size={28} /> : <span className="lwf-node-icon">A</span>,
      title: job.goal?.trim() || "Runs its routine",
      sub: workState === "done" ? <>{botName} · <span className="is-done">✓ done {latest ? liveTime(latest.fired_at) : ""}</span></>
        : workState === "needs" ? <>{botName} · <span className="is-needs">{latest?.outcome_status === "failed" ? "failed · needs you" : "check the outcome"}</span></>
        : workState === "next" ? `${botName} · next` : `${botName} · ${latest ? runLabel(latest).toLowerCase() : ""}`,
      state: workState,
    },
    ...shown.map(action => ({
      key: `a:${action}`,
      icon: <span className="lwf-node-icon"><CheckIcon /></span>,
      title: action,
      sub: `${botName} · allowed without asking`,
      state: "next" as NodeState,
    })),
  ];
  if (actions.length > shown.length) nodes.push({ key: "more", icon: <span className="lwf-node-icon">+</span>, title: `${actions.length - shown.length} more actions`, sub: "Allowed without asking", state: "next" });
  nodes.push(actions.length === 0
    ? { key: "ask", icon: <span className="lwf-node-icon">?</span>, title: "Asks before acting", sub: "No actions granted yet", state: "next" }
    : { key: "cap", icon: <span className="lwf-node-icon">¢</span>, title: "Spend ceiling", sub: job.max_run_credits ? `Up to ${job.max_run_credits} credits a run` : "No spend granted", state: "next" });

  const doneCount = nodes.filter(node => node.state === "done").length;
  return (
    <section className="lwf-card lwf-plan" aria-label="Plan">
      <div className="lwf-card-head">
        <h2>Plan · {latest ? `${doneCount} of ${nodes.length} steps done` : `${nodes.length} steps`}</h2>
        <span className="lwf-card-end">
          {bot ? <span className="lwf-legend"><span><LiveBotAvatar id={bot.id} name={bot.name} size={14} />{bot.name}</span></span> : null}
          <button type="button" className="lwf-btn lwf-btn-sm" onClick={onEdit}>Edit plan</button>
          <button type="button" className="lwf-btn lwf-btn-dark lwf-btn-sm" disabled={!job.enabled || run?.state === "starting" || run?.state === "queued"}
            title={job.enabled ? "Start this workflow now, the same way its schedule would" : "Turn the workflow on to run it"} onClick={onRun}>
            <PlayIcon />{run?.state === "starting" ? "Starting…" : run?.state === "queued" ? "Running…" : "Run from here"}
          </button>
        </span>
      </div>
      <div className="lwf-graph" role="list" aria-label={`Steps of ${job.name}`}>
        {nodes.map((node, index) => (
          <React.Fragment key={node.key}>
            {index > 0 ? <span className={`lwf-link${node.state === "next" ? " is-next" : ""}`} aria-hidden="true" /> : null}
            <div className={`lwf-node${node.state === "needs" ? " is-needs" : node.state === "next" ? " is-next" : ""}`} role="listitem">
              {node.icon}
              <span className="lwf-node-text">
                <strong title={node.title}>{node.title}</strong>
                <span>{node.sub}</span>
              </span>
            </div>
          </React.Fragment>
        ))}
      </div>
      <div className="lwf-plan-foot">
        {run ? <p className="lwf-note" role={run.state === "error" ? "alert" : "status"} style={run.state === "error" ? { color: "#a8470f" } : undefined}>{run.message}</p>
          : <p className="lwf-note">Run from here starts it now with the same limits and approvals as its schedule.</p>}
        {latest?.error ? <p className="lwf-note" style={{ color: "#a8470f" }}>Last error: {latest.error}</p> : job.last_error ? <p className="lwf-note" style={{ color: "#a8470f" }}>Last error: {job.last_error}</p> : null}
      </div>
    </section>
  );
}

function PlusIcon() {
  return <svg width="13" height="13" viewBox="0 0 14 14" aria-hidden="true"><path d="M7 2v10M2 7h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>;
}
function PauseIcon() {
  return <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M4 2.5v7M8 2.5v7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>;
}
function PlayIcon() {
  return <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M3.5 2.2 9.5 6l-6 3.8z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /></svg>;
}
function CheckIcon() {
  return <svg width="13" height="13" viewBox="0 0 14 14" aria-hidden="true"><path d="m3 7.4 2.6 2.6L11 4.4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}
function SparkIcon() {
  return <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" style={{ flex: "none" }}><path d="M7 1.5v3M7 9.5v3M1.5 7h3M9.5 7h3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>;
}
function ArrowUpIcon() {
  return <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 10V2M2.5 5.5 6 2l3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}
function ClockIcon() {
  return <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true"><g fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"><circle cx="8" cy="8" r="6" /><path d="M8 4.5V8l2.5 1.5" /></g></svg>;
}
