"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Button, Card, CardDesc, CardTitle } from "@naelao/ui";
import { useActiveSpace } from "@/lib/active-space-context";
import { useProduct } from "@/lib/product-context";
import { useSessionCredentials } from "@/lib/auth-provider";
import { createThread, listAgentDefinitions, listMySpaces, listProjectStewardReviews, listProjects, listScheduledJobs, listThreads, recordProjectStewardDecision, type AgentDefinitionSummary, type Project, type ProjectStewardReview, type ScheduledJob, type ThreadSummary } from "@/lib/api";
import { BotAvatar, botFallbackName } from "@/lib/botAvatar";
import { relativeTime } from "@/lib/relativeTime";
import { canManageSpaceSettings } from "@/lib/roles";

export default function ProjectBotsPage() {
  const product = useProduct();
  const { activeSpaceId, isChildSpace } = useActiveSpace();
  const session = useSessionCredentials();
  const router = useRouter();
  const [projects, setProjects] = React.useState<Project[]>([]);
  const [agents, setAgents] = React.useState<AgentDefinitionSummary[]>([]);
  const [threads, setThreads] = React.useState<ThreadSummary[]>([]);
  const [scheduledJobs, setScheduledJobs] = React.useState<ScheduledJob[]>([]);
  const [stewardReviews, setStewardReviews] = React.useState<ProjectStewardReview[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState(false);
  const [creatingProjectId, setCreatingProjectId] = React.useState<string | null>(null);
  const [canDecideReviews, setCanDecideReviews] = React.useState(false);
  const [savingReviewKey, setSavingReviewKey] = React.useState<string | null>(null);
  const [decisionError, setDecisionError] = React.useState(false);
  const [groupOpen, setGroupOpen] = React.useState(false);
  const [groupProjectId, setGroupProjectId] = React.useState("");
  const [groupName, setGroupName] = React.useState("");
  const [groupMembers, setGroupMembers] = React.useState<string[]>([]);
  const [groupCreating, setGroupCreating] = React.useState(false);
  const [groupError, setGroupError] = React.useState<string | null>(null);
  const [reviewNotes, setReviewNotes] = React.useState<Record<string, string>>({});

  const refresh = React.useCallback(async () => {
    if (!session) return;
    setLoading(true);
    setLoadError(false);
    setProjects([]);
    setAgents([]);
    setThreads([]);
      setScheduledJobs([]);
      setStewardReviews([]);
    setCanDecideReviews(false);
    try {
      const [nextProjects, nextAgents, nextThreads, nextJobs, nextReviews, businesses] = await Promise.all([
        listProjects(activeSpaceId, session, { includeSubspaces: true }),
        listAgentDefinitions(activeSpaceId, session),
        listThreads(activeSpaceId, session),
        listScheduledJobs(activeSpaceId, session, { projectId: null, visibleProjects: true }),
        listProjectStewardReviews(activeSpaceId, session),
        isChildSpace ? listMySpaces(product.space_id, session) : Promise.resolve([]),
      ]);
      setProjects(nextProjects.filter((project) => project.status === "active"));
      setAgents(nextAgents);
      setThreads(nextThreads.filter((thread) => thread.project_id && !thread.parent_thread_id && thread.thread_kind === "primary"));
      setScheduledJobs(nextJobs);
      setStewardReviews(nextReviews);
      const business = businesses.find((item) => item.id === activeSpaceId);
      setCanDecideReviews(canManageSpaceSettings(isChildSpace, business?.role));
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [activeSpaceId, session, isChildSpace, product.space_id]);

  React.useEffect(() => { void refresh(); }, [refresh]);

  const agentById = React.useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents]);
  const latestThreadByProject = React.useMemo(() => {
    const latest = new Map<string, ThreadSummary>();
    for (const thread of threads) {
      const projectId = thread.project_id;
      if (!projectId) continue;
      const current = latest.get(projectId);
      if (!current || new Date(thread.updated_at).getTime() > new Date(current.updated_at).getTime()) latest.set(projectId, thread);
    }
    return latest;
  }, [threads]);


  const botName = React.useCallback((id: string) => agentById.get(id)?.name ?? agentById.get(id.replace(/^[^:]*:/, ""))?.name ?? botFallbackName(id), [agentById]);
  /** Bots a project may use: its allowed list (plus default); no list => every space bot definition. */
  const projectBotIds = React.useCallback((project: Project): string[] => {
    const ids = new Set<string>();
    if (project.default_agent_id) ids.add(project.default_agent_id);
    if (project.allowed_agent_ids && project.allowed_agent_ids.length > 0) project.allowed_agent_ids.forEach((id) => ids.add(id));
    else agents.forEach((agent) => ids.add(agent.id));
    return [...ids];
  }, [agents]);
  const roster = React.useMemo(() => {
    const byBot = new Map<string, { id: string; projects: Project[]; lastActivity: string | null }>();
    for (const project of projects) {
      const ids = new Set<string>();
      if (project.default_agent_id) ids.add(project.default_agent_id);
      (project.allowed_agent_ids ?? []).forEach((id) => ids.add(id));
      for (const id of ids) {
        const entry = byBot.get(id) ?? { id, projects: [], lastActivity: null };
        entry.projects.push(project);
        const latest = latestThreadByProject.get(project.id);
        if (latest && (!entry.lastActivity || new Date(latest.updated_at) > new Date(entry.lastActivity))) entry.lastActivity = latest.updated_at;
        byBot.set(id, entry);
      }
    }
    return [...byBot.values()];
  }, [projects, latestThreadByProject]);
  const groupThreads = React.useMemo(
    () => threads.filter((thread) => (thread.group_agent_ids?.length ?? 0) >= 2).sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()),
    [threads],
  );
  const groupProject = projects.find((project) => project.id === groupProjectId);
  const groupCandidates = groupProject ? projectBotIds(groupProject) : [];

  function openGroupDialog() {
    setGroupProjectId(projects[0]?.id ?? "");
    setGroupName("");
    setGroupMembers([]);
    setGroupError(null);
    setGroupOpen(true);
  }

  function toggleMember(id: string) {
    setGroupMembers((current) => current.includes(id) ? current.filter((item) => item !== id) : current.length >= 5 ? current : [...current, id]);
  }

  async function createGroup() {
    if (!session || groupCreating || !groupProject || groupMembers.length < 2 || groupMembers.length > 5) return;
    setGroupCreating(true);
    setGroupError(null);
    try {
      const thread = await createThread(activeSpaceId, session, { title: groupName.trim() || "Bot group", project_id: groupProject.id, group_agent_ids: groupMembers });
      router.push(`/p/${product.slug}/threads/${thread.id}`);
    } catch {
      setGroupError("Couldn’t create that group. Pick 2 to 5 bots allowed in the project and try again.");
      setGroupCreating(false);
    }
  }

  async function startBotThread(project: Project, agentId: string) {
    if (!session || creatingProjectId) return;
    setCreatingProjectId(project.id);
    try {
      const existing = threads.filter((thread) => thread.project_id === project.id && !(thread.group_agent_ids?.length)).sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime())[0];
      if (existing && (!project.default_agent_id || project.default_agent_id === agentId)) { openThread(existing.id); return; }
      const thread = await createThread(activeSpaceId, session, { project_id: project.id, title: botName(agentId) });
      router.push(`/p/${product.slug}/threads/${thread.id}`);
    } catch {
      setLoadError(true);
      setCreatingProjectId(null);
    }
  }

  async function startThread(project: Project, panel?: "crons") {
    if (!session || creatingProjectId) return;
    setCreatingProjectId(project.id);
    try {
      const thread = await createThread(activeSpaceId, session, { project_id: project.id, title: "Project Bot" });
      router.push(`/p/${product.slug}/threads/${thread.id}${panel ? `?panel=${panel}` : ""}`);
    } catch {
      setLoadError(true);
      setCreatingProjectId(null);
    }
  }

  const openThread = (threadId: string, panel?: "crons") => router.push(`/p/${product.slug}/threads/${threadId}${panel ? `?panel=${panel}` : ""}`);

  async function decideReview(review: ProjectStewardReview, action: "acknowledge" | "snooze" | "dismiss") {
    if (!session || !canDecideReviews || savingReviewKey) return;
    setSavingReviewKey(review.review_key);
    setDecisionError(false);
    try {
      await recordProjectStewardDecision(activeSpaceId, session, { projectId: review.project_id, reviewKey: review.review_key,
        recommendation: review.recommendation, action, ...(reviewNotes[review.review_key]?.trim() ? { note: reviewNotes[review.review_key]!.trim() } : {}) });
      await refresh();
    } catch {
      setDecisionError(true);
    } finally {
      setSavingReviewKey(null);
    }
  }

  return (
    <div className="page-view">
      <div className="page-header">
        <div className="page-title">Project Bots</div>
        <div className="page-subtitle">Internal planners for your projects. Each Bot uses the project’s own threads, knowledge, permissions, and workspace.</div>
      </div>
      <div role="note" style={{ border: "1px solid var(--border)", borderRadius: "var(--radius-sm)", padding: 12, marginBottom: 16, color: "var(--text2)", fontSize: 12.5 }}>
        Project Bots use the same planner and worker system as the Space Assistant, scoped to one project. Customer-facing channel handlers are separate extensions and never open these internal threads.
      </div>

      {!loading && !loadError && stewardReviews.length > 0 && (
        <section aria-labelledby="portfolio-review-title" className="settings-block" style={{ padding: 14, marginBottom: 16 }}>
          <div id="portfolio-review-title" style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Project review signals</div>
          <p style={{ margin: "0 0 10px", color: "var(--text3)", fontSize: 12 }}>
            Deterministic signals from project activity, routine failures, blocked work, and external extension connection health. They are advisory only. Owner/admin review choices are recorded against the current evidence; no Bot or extension is paused and no project is archived or deleted.
          </p>
          {decisionError && <p role="alert" style={{ color: "#dc2626", fontSize: 12 }}>Couldn’t save that review decision. Refresh and try again.</p>}
          <ul style={{ display: "grid", gap: 8, listStyle: "none", padding: 0, margin: 0 }}>
            {stewardReviews.map((review) => (
              <li key={`${review.project_id}:${review.recommendation}`} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                <span style={{ fontSize: 12, color: "var(--text2)" }}>
                  <strong>{review.project_name}</strong> · {review.recommendation === "inspect_routine"
                    ? `${review.evidence.find((item) => item.kind === "routine_failures")?.count ?? 0} routine failure(s)`
                    : review.recommendation === "review_blocked_work"
                      ? `${review.evidence.find((item) => item.kind === "blocked_tasks")?.count ?? 0} blocked task(s)`
                      : review.recommendation === "inspect_extension_health"
                        ? `${review.evidence.find((item) => item.kind === "connection_failures")?.count ?? 0} external extension connection(s) need attention`
                        : `No activity for ${review.evidence.find((item) => item.kind === "inactivity")?.days ?? 0} days${review.evidence.find((item) => item.kind === "active_extensions") ? ` · ${review.evidence.find((item) => item.kind === "active_extensions")?.count} active extension(s)` : ""}`} · {review.confidence} confidence
                </span>
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  {review.decision && <span style={{ fontSize: 11, color: "var(--text3)" }}>Reviewed by {review.decision.actor_id}</span>}
                  {canDecideReviews && <>
                    <Button variant="ghost" disabled={savingReviewKey !== null} onClick={() => void decideReview(review, "acknowledge")}>{savingReviewKey === review.review_key ? "Saving…" : "Mark reviewed"}</Button>
                    <Button variant="ghost" disabled={savingReviewKey !== null} onClick={() => void decideReview(review, "snooze")}>Snooze 7 days</Button>
                    <Button variant="ghost" disabled={savingReviewKey !== null} onClick={() => void decideReview(review, "dismiss")}>Dismiss</Button>
                  </>}
                  <Button variant="secondary" onClick={() => router.push(`/p/${product.slug}/projects/${review.project_id}`)}>Review project</Button>
                </div>
                {canDecideReviews && <label style={{ display: "grid", gap: 4, flexBasis: "100%", fontSize: 11, color: "var(--text3)" }}>
                  Review note (optional)
                  <textarea
                    value={reviewNotes[review.review_key] ?? ""}
                    maxLength={240}
                    rows={2}
                    aria-label={`Review note for ${review.project_name}`}
                    placeholder="Record why this project still needs attention or may be obsolete."
                    onChange={(event) => setReviewNotes((current) => ({ ...current, [review.review_key]: event.target.value }))}
                    style={{ width: "100%", resize: "vertical", background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 6, padding: "8px 10px", font: "inherit", fontSize: 12 }}
                  />
                </label>}
                {review.decision?.note && <p style={{ flexBasis: "100%", margin: 0, fontSize: 11, color: "var(--text3)" }}>Review note: {review.decision.note}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {!loading && !loadError && projects.length > 0 && (
        <>
          <section aria-labelledby="bots-roster-title" style={{ marginBottom: 20 }}>
            <div id="bots-roster-title" style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Bots</div>
            {roster.length === 0 ? (
              <p style={{ color: "var(--text3)", fontSize: 12.5, margin: 0 }}>No bots are assigned to your projects yet.</p>
            ) : (
              <div className="grid-3">
                {roster.map((bot) => {
                  const name = botName(bot.id);
                  const description = agentById.get(bot.id)?.description ?? agentById.get(bot.id.replace(/^[^:]*:/, ""))?.description;
                  const firstProject = bot.projects[0]!;
                  return (
                    <Card key={bot.id}>
                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <BotAvatar id={bot.id} name={name} size={40} />
                        <div style={{ minWidth: 0 }}>
                          <CardTitle>{name}</CardTitle>
                          <div style={{ fontSize: 11, color: "var(--text3)" }}>{bot.lastActivity ? `Active ${relativeTime(bot.lastActivity)}` : "No activity yet"}</div>
                        </div>
                      </div>
                      <CardDesc>{description ?? "Project Bot"}</CardDesc>
                      <div style={{ fontSize: 11.5, color: "var(--text3)", margin: "8px 0 10px" }}>
                        {bot.projects.map((project) => project.name).join(", ")}
                      </div>
                      <Button disabled={creatingProjectId !== null} onClick={() => void startBotThread(firstProject, bot.id)}>Chat</Button>
                    </Card>
                  );
                })}
              </div>
            )}
          </section>

          <section aria-labelledby="bots-groups-title" style={{ marginBottom: 20 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
              <div id="bots-groups-title" style={{ fontSize: 13, fontWeight: 600 }}>Groups</div>
              <Button variant="secondary" onClick={openGroupDialog}>New group</Button>
            </div>
            {groupOpen && (
              <div role="dialog" aria-label="New bot group" className="settings-block" style={{ padding: 14, marginBottom: 12, display: "grid", gap: 10 }}>
                <label style={{ display: "grid", gap: 4, fontSize: 12, color: "var(--text3)" }}>
                  Project
                  <select value={groupProjectId} onChange={(event) => { setGroupProjectId(event.target.value); setGroupMembers([]); }}
                    style={{ background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 6, padding: "8px 10px", font: "inherit", fontSize: 13 }}>
                    {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                  </select>
                </label>
                <label style={{ display: "grid", gap: 4, fontSize: 12, color: "var(--text3)" }}>
                  Group name
                  <input value={groupName} maxLength={80} onChange={(event) => setGroupName(event.target.value)} placeholder="Launch crew"
                    style={{ background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 6, padding: "8px 10px", font: "inherit", fontSize: 13 }} />
                </label>
                <fieldset style={{ border: 0, margin: 0, padding: 0, display: "grid", gap: 6 }}>
                  <legend style={{ fontSize: 12, color: "var(--text3)", marginBottom: 4 }}>Members (pick 2 to 5) · {groupMembers.length} selected</legend>
                  {groupCandidates.length === 0 && <span style={{ fontSize: 12, color: "var(--text3)" }}>No bots available for this project.</span>}
                  {groupCandidates.map((id) => (
                    <label key={id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                      <input type="checkbox" checked={groupMembers.includes(id)} disabled={!groupMembers.includes(id) && groupMembers.length >= 5} onChange={() => toggleMember(id)} />
                      <BotAvatar id={id} name={botName(id)} size={22} />
                      {botName(id)}
                    </label>
                  ))}
                </fieldset>
                {groupError && <p role="alert" style={{ color: "#dc2626", fontSize: 12, margin: 0 }}>{groupError}</p>}
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <Button disabled={groupCreating || groupMembers.length < 2 || groupMembers.length > 5} onClick={() => void createGroup()}>{groupCreating ? "Creating…" : "Create group"}</Button>
                  <Button variant="ghost" disabled={groupCreating} onClick={() => setGroupOpen(false)}>Cancel</Button>
                </div>
              </div>
            )}
            {groupThreads.length === 0 ? (
              <p style={{ color: "var(--text3)", fontSize: 12.5, margin: 0 }}>No groups yet. Create one to have 2 to 5 bots work together in a single chat.</p>
            ) : (
              <div className="grid-3">
                {groupThreads.map((thread) => {
                  const members = thread.group_agent_ids ?? [];
                  const project = projects.find((item) => item.id === thread.project_id);
                  return (
                    <Card key={thread.id}>
                      <button type="button" onClick={() => openThread(thread.id)} aria-label={`Open group ${thread.title ?? "Bot group"}`}
                        style={{ all: "unset", cursor: "pointer", display: "grid", gap: 8, width: "100%" }}>
                        <CardTitle>{thread.title ?? "Bot group"}</CardTitle>
                        <span style={{ display: "flex", alignItems: "center" }}>
                          {members.map((id, index) => <span key={id} style={{ marginLeft: index === 0 ? 0 : -8 }}><BotAvatar id={id} name={botName(id)} size={28} ring /></span>)}
                        </span>
                        <span style={{ fontSize: 11.5, color: "var(--text3)" }}>{project?.name ?? "Project"} · {members.length} bots · updated {relativeTime(thread.updated_at)}</span>
                      </button>
                    </Card>
                  );
                })}
              </div>
            )}
          </section>
          <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Projects</div>
        </>
      )}

      {loading ? (
        <p style={{ color: "var(--text3)", fontSize: 13 }}>Loading project Bots…</p>
      ) : loadError ? (
        <div role="alert" style={{ display: "flex", alignItems: "center", gap: 12, color: "#dc2626", fontSize: 13 }}>
          <span>Couldn’t load project Bots or start that thread.</span>
          <Button variant="secondary" onClick={() => void refresh()}>Retry</Button>
        </div>
      ) : projects.length === 0 ? (
        <div className="settings-block" style={{ padding: 16 }}>
          <CardTitle>No projects yet</CardTitle>
          <CardDesc>Create a project to get a project-scoped Bot with its own internal threads and workspace.</CardDesc>
          <Button style={{ marginTop: 12 }} onClick={() => router.push(`/p/${product.slug}/projects/all`)}>Create a project</Button>
        </div>
      ) : (
        <div className="grid-3">
          {projects.map((project) => {
            const planner = project.default_agent_id ? agentById.get(project.default_agent_id) : undefined;
            const latestThread = latestThreadByProject.get(project.id);
            const projectJobs = scheduledJobs.filter((job) => job.project_id === project.id);
            const nextRoutine = projectJobs
              .filter((job) => job.enabled && job.next_run_at != null)
              .sort((a, b) => a.next_run_at! - b.next_run_at!)[0];
            const isCreating = creatingProjectId === project.id;
            return (
              <Card key={project.id}>
                <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
                  <div>
                    <CardTitle>{project.name}</CardTitle>
                    <div style={{ fontSize: 11, color: "var(--text3)", marginTop: 3 }}>Internal Project Bot · Project scoped</div>
                  </div>
                  <span className="badge badge-blue">Planner</span>
                </div>
                <CardDesc>{planner?.name ?? "Project Bot"}{project.description ? ` · ${project.description}` : ""}</CardDesc>
                <div style={{ minHeight: 34, fontSize: 11.5, color: "var(--text3)", margin: "10px 0" }}>
                  {latestThread ? `Last thread activity ${relativeTime(latestThread.updated_at)}` : "No project threads yet"}
                </div>
                <div style={{ minHeight: 30, fontSize: 11.5, color: "var(--text3)", marginBottom: 10 }}>
                  {nextRoutine
                    ? `Next routine: ${nextRoutine.name} · ${relativeTime(new Date(nextRoutine.next_run_at!).toISOString())}`
                    : projectJobs.length > 0
                      ? `${projectJobs.length} routine${projectJobs.length === 1 ? "" : "s"} paused`
                      : "No proactive routine set"}
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {latestThread && <Button variant="secondary" onClick={() => openThread(latestThread.id)}>Continue</Button>}
                  <Button variant="secondary" disabled={creatingProjectId !== null} onClick={() => latestThread ? openThread(latestThread.id, "crons") : void startThread(project, "crons")}>Routines</Button>
                  <Button disabled={creatingProjectId !== null} onClick={() => void startThread(project)}>
                    {isCreating ? "Opening…" : latestThread ? "New thread" : "Talk to Project Bot"}
                  </Button>
                  <Button variant="ghost" onClick={() => router.push(`/p/${product.slug}/projects/${project.id}`)}>Project settings</Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
