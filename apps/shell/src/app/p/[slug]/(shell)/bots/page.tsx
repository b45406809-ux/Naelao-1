"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Button, Card, CardDesc, CardTitle } from "@naelao/ui";
import { useActiveSpace } from "@/lib/active-space-context";
import { useProduct } from "@/lib/product-context";
import { useSessionCredentials } from "@/lib/auth-provider";
import { acceptBotGroupInvitation, actOnBotOwnershipTransfer, convertLegacyBotSharing, createBotGroup, createThread, declineBotGroupInvitation, inviteBotToGroup, leaveBotGroup, listAgentDefinitions, listBotGroupCandidates, listBotGroupInvitations, listBotOwnershipTransfers, listMySpaces, listProjectStewardReviews, listProjects, listScheduledJobs, listSpaceManagedBotGroupMemberships, listSpaceMembers, listThreads, previewLegacyBotSharing, removeBotFromGroup, requestBotOwnershipTransfer, recordProjectStewardDecision, retireLegacyBotSharing, type AgentDefinitionSummary, type BotGroupAccessPreset, type BotGroupCandidate, type BotGroupInvitation, type BotOwnershipTransfer, type LegacyBotSharingPreview, type Project, type ProjectStewardReview, type ScheduledJob, type SpaceManagedBotGroupMembership, type SpaceMember, type ThreadSummary } from "@/lib/api";
import { BotAvatar } from "@/lib/botAvatar";
import { relativeTime } from "@/lib/relativeTime";
import { canManageSpaceSettings } from "@/lib/roles";
import { botChatHref, botHref } from "@/lib/bot-routes";
import { botColor } from "@/lib/bot-color";
import "@/app/live-pages-core-lists.css";
import { LiveBotAvatar, LiveCard, LiveChips, LivePage, LivePageHeader, LivePill } from "@/components/live/LivePage";
import { LiveIcon } from "@/components/live/icons";

type BotsFilter = "all" | "mine" | "groups" | "paused";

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
  const [groupName, setGroupName] = React.useState("");
  const [groupHostBotId, setGroupHostBotId] = React.useState("");
  const [groupPoolEnabled, setGroupPoolEnabled] = React.useState(false);
  const [groupMembers, setGroupMembers] = React.useState<string[]>([]); // guest bot ids
  const [groupPreset, setGroupPreset] = React.useState<BotGroupAccessPreset>("read_only");
  const [groupTarget, setGroupTarget] = React.useState("");
  const [groupInvitations, setGroupInvitations] = React.useState<BotGroupInvitation[]>([]);
  const [adminGroupMemberships, setAdminGroupMemberships] = React.useState<SpaceManagedBotGroupMembership[]>([]);
  const [adminGroupLoadError, setAdminGroupLoadError] = React.useState(false);
  const [legacySharingPreview, setLegacySharingPreview] = React.useState<LegacyBotSharingPreview | null>(null);
  const [legacySharingLoadError, setLegacySharingLoadError] = React.useState(false);
  const [legacySharingAction, setLegacySharingAction] = React.useState(false);
  const [legacySharingError, setLegacySharingError] = React.useState<string | null>(null);
  const [ownershipTransfers, setOwnershipTransfers] = React.useState<BotOwnershipTransfer[]>([]);
  const [spaceMembers, setSpaceMembers] = React.useState<SpaceMember[]>([]);
  const [transferRecipientByBot, setTransferRecipientByBot] = React.useState<Record<string, string>>({});
  const [ownershipActionId, setOwnershipActionId] = React.useState<string | null>(null);
  const [ownershipError, setOwnershipError] = React.useState<string | null>(null);
  const [groupCandidates, setGroupCandidates] = React.useState<BotGroupCandidate[]>([]);
  const [acceptedGroupPresets, setAcceptedGroupPresets] = React.useState<Record<string, BotGroupAccessPreset>>({});
  const [groupActionId, setGroupActionId] = React.useState<string | null>(null);
  const [groupCreating, setGroupCreating] = React.useState(false);
  const [groupError, setGroupError] = React.useState<string | null>(null);
  const [reviewNotes, setReviewNotes] = React.useState<Record<string, string>>({});
  const [filter, setFilter] = React.useState<BotsFilter>("all");

  const refresh = React.useCallback(async () => {
    if (!session) return;
    setLoading(true);
    setLoadError(false);
    setProjects([]);
    setAgents([]);
    setThreads([]);
    setGroupCandidates([]);
    setGroupInvitations([]);
    setAdminGroupMemberships([]);
    setAdminGroupLoadError(false);
    setLegacySharingPreview(null);
    setLegacySharingLoadError(false);
    setLegacySharingError(null);
    setOwnershipTransfers([]);
    setSpaceMembers([]);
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
      try {
        setGroupInvitations((await listBotGroupInvitations(activeSpaceId, session)).filter((invite) => invite.space_id === activeSpaceId));
      } catch {
        // Group invitations are additive UI; keep the rest of the Bots page usable if an older
        // staging deployment does not yet expose these routes.
      }
      try {
        setOwnershipTransfers(await listBotOwnershipTransfers(activeSpaceId, session));
        setSpaceMembers(await listSpaceMembers(activeSpaceId, session));
      } catch {
        setOwnershipTransfers([]);
        setSpaceMembers([]);
      }
      try {
        setGroupCandidates(await listBotGroupCandidates(activeSpaceId, session));
      } catch {
        setGroupCandidates([]);
      }
      const business = businesses.find((item) => item.id === activeSpaceId);
      const canManageSpace = canManageSpaceSettings(isChildSpace, business?.role);
      setCanDecideReviews(canManageSpace);
      if (canManageSpace) {
        try {
          setAdminGroupMemberships(await listSpaceManagedBotGroupMemberships(activeSpaceId, session));
          setAdminGroupLoadError(false);
        } catch {
          setAdminGroupMemberships([]);
          setAdminGroupLoadError(true);
        }
        try {
          setLegacySharingPreview(await previewLegacyBotSharing(activeSpaceId, session));
          setLegacySharingLoadError(false);
        } catch {
          setLegacySharingPreview(null);
          setLegacySharingLoadError(true);
        }
      } else setAdminGroupMemberships([]);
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


  const projectBotName = React.useCallback((project: Project) => {
    const id = project.default_agent_id;
    return (id && (agentById.get(id)?.name ?? agentById.get(id.replace(/^[^:]*:/, ""))?.name)) || `${project.name} Bot`;
  }, [agentById]);
  const botProjects = React.useMemo(() => projects.filter((project) => project.default_agent_id), [projects]);
  const ownedBotIds = React.useMemo(() => new Set(groupCandidates.filter((candidate) => candidate.owned_by_viewer).map((candidate) => candidate.id)), [groupCandidates]);
  const matchesFilter = React.useCallback((project: Project) => {
    if (filter === "mine") return ownedBotIds.has(project.id) || (!!session && project.created_by === session.endUserId);
    if (filter === "paused") return !!project.bot_paused;
    return filter === "all";
  }, [filter, ownedBotIds, session]);
  const pausedCount = React.useMemo(() => projects.filter((project) => project.bot_paused).length, [projects]);
  const botGroupNameById = React.useMemo(() => new Map(groupCandidates.map((candidate) => [candidate.id, candidate.name])), [groupCandidates]);
  const ownedGroupCandidates = React.useMemo(() => groupCandidates.filter((candidate) => candidate.owned_by_viewer), [groupCandidates]);
  const groupHostHasDailyCap = (projects.find((project) => project.id === groupHostBotId)?.daily_spend_cap_credits ?? 0) > 0;
  const groupThreads = React.useMemo(
    () => threads.filter((thread) => (thread.bot_group_members?.length ?? 0) >= 1 || (!legacySharingPreview?.legacy_sharing_retired && (thread.group_project_ids?.length ?? 0) >= 2)).sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()),
    [threads, legacySharingPreview?.legacy_sharing_retired],
  );

  async function runLegacySharingAction(action: "convert" | "retire") {
    if (!session || legacySharingAction) return;
    if (action === "retire" && !window.confirm("Retire legacy project sharing for this Space? Bots will remain owner-only, pending quarantine records stay private, and this action cannot be reversed from the app.")) return;
    setLegacySharingAction(true);
    setLegacySharingError(null);
    try {
      if (action === "convert") await convertLegacyBotSharing(activeSpaceId, session, 20);
      else await retireLegacyBotSharing(activeSpaceId, session);
      await refresh();
    } catch {
      setLegacySharingError(action === "convert"
        ? "The conversion batch did not finish. Refresh the preview and retry."
        : "Retirement was not recorded. Refresh the preview and retry, or contact support if this keeps happening.");
    } finally {
      setLegacySharingAction(false);
    }
  }

  function openGroupDialog() {
    setGroupName("");
    setGroupHostBotId(ownedGroupCandidates[0]?.id ?? "");
    setGroupPoolEnabled(false);
    setGroupMembers([]);
    setGroupPreset("read_only");
    setGroupTarget("");
    setGroupError(null);
    setGroupOpen(true);
  }

  function toggleMember(id: string) {
    setGroupMembers((current) => current.includes(id) ? current.filter((item) => item !== id) : current.length >= 4 ? current : [...current, id]);
  }

  async function createGroup() {
    if (!session || groupCreating || !groupHostBotId || groupMembers.length < 1 || groupMembers.length > 4 || (groupPreset === "edit_named_target" && !groupTarget.trim())) return;
    setGroupCreating(true);
    setGroupError(null);
    try {
      const result = await createBotGroup(activeSpaceId, session, { hostBotId: groupHostBotId, title: groupName.trim() || "Bot group", poolEnabled: groupPoolEnabled && groupHostHasDailyCap });
      for (const memberBotId of groupMembers) {
        await inviteBotToGroup(activeSpaceId, result.thread.id, session, {
          memberBotId, requestedPreset: groupPreset,
          ...(groupPreset === "edit_named_target" ? { requestedTarget: groupTarget.trim() } : {}),
        });
      }
      router.push(botChatHref(product.slug, groupHostBotId, result.thread.id));
    } catch {
      setGroupError("The group may have been created, but an invitation failed. Refresh to review it and invite any remaining bots.");
      await refresh();
      setGroupCreating(false);
    }
  }

  function acceptedPresetOptions(invitation: BotGroupInvitation): BotGroupAccessPreset[] {
    if (invitation.requested_preset === "full") return ["read_only", "shared_files", "full"];
    if (invitation.requested_preset === "shared_files") return ["read_only", "shared_files"];
    if (invitation.requested_preset === "edit_named_target") return ["read_only", "edit_named_target"];
    return ["read_only"];
  }

  async function respondToInvitation(invitation: BotGroupInvitation, accept: boolean) {
    if (!session || groupActionId) return;
    setGroupActionId(invitation.id);
    setGroupError(null);
    try {
      if (accept) await acceptBotGroupInvitation(activeSpaceId, invitation.id, session, { acceptedPreset: acceptedGroupPresets[invitation.id] ?? invitation.requested_preset });
      else await declineBotGroupInvitation(activeSpaceId, invitation.id, session);
      await refresh();
    } catch {
      setGroupError("Couldn’t update this invitation. Refresh and try again.");
    } finally {
      setGroupActionId(null);
    }
  }

  async function updateGroupMember(thread: ThreadSummary, botId: string, remove: boolean) {
    if (!session || groupActionId) return;
    setGroupActionId(`${thread.id}:${botId}`);
    setGroupError(null);
    try {
      if (remove) await removeBotFromGroup(activeSpaceId, thread.id, botId, session);
      else await leaveBotGroup(activeSpaceId, thread.id, botId, session);
      await refresh();
    } catch {
      setGroupError("Couldn’t update group membership. Refresh and try again.");
    } finally {
      setGroupActionId(null);
    }
  }

  async function removeAdminManagedGroupBot(membership: SpaceManagedBotGroupMembership) {
    if (!session || groupActionId) return;
    const actionId = `admin:${membership.thread_id}:${membership.bot_id}`;
    if (!window.confirm(`Remove ${membership.bot_name} from the group hosted by ${membership.host_bot_name}? This revokes future access. The group chat remains private to its owners and members.`)) return;
    setGroupActionId(actionId);
    setGroupError(null);
    try {
      await removeBotFromGroup(activeSpaceId, membership.thread_id, membership.bot_id, session);
      await refresh();
    } catch {
      setGroupError("Couldn’t remove this bot from the group. Refresh and try again.");
    } finally {
      setGroupActionId(null);
    }
  }

  async function offerBotTransfer(project: Project) {
    const recipientUserId = transferRecipientByBot[project.id]?.trim();
    if (!session || !recipientUserId || ownershipActionId) return;
    setOwnershipActionId(project.id);
    setOwnershipError(null);
    try {
      await requestBotOwnershipTransfer(activeSpaceId, project.id, recipientUserId, session);
      setTransferRecipientByBot((current) => ({ ...current, [project.id]: "" }));
      await refresh();
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      setOwnershipError(message.includes("legacy_project_membership_requires_migration")
        ? `Resolve legacy bot sharing for ${project.name} before transferring it.`
        : `Couldn’t offer ${project.name} to that Space member. Refresh and try again.`);
    } finally {
      setOwnershipActionId(null);
    }
  }

  async function respondToOwnershipTransfer(transfer: BotOwnershipTransfer, action: "accept" | "decline" | "cancel") {
    if (!session || ownershipActionId) return;
    setOwnershipActionId(transfer.id);
    setOwnershipError(null);
    try {
      await actOnBotOwnershipTransfer(activeSpaceId, transfer.id, action, session);
      await refresh();
    } catch {
      setOwnershipError("Couldn’t update this ownership offer. Refresh and try again.");
    } finally {
      setOwnershipActionId(null);
    }
  }

  async function startBotThread(project: Project) {
    if (!session || creatingProjectId) return;
    const existing = latestThreadByProject.get(project.id);
    if (existing && !(existing.group_project_ids?.length) && !(existing.bot_group_members?.length)) { openThread(project.id, existing.id); return; }
    setCreatingProjectId(project.id);
    try {
      const thread = await createThread(activeSpaceId, session, { project_id: project.id, title: projectBotName(project), thread_tier: "tier_4_scratchpad" });
      router.push(botChatHref(product.slug, project.id, thread.id));
    } catch {
      setLoadError(true);
      setCreatingProjectId(null);
    }
  }

  async function startThread(project: Project, panel?: "crons") {
    if (!session || creatingProjectId) return;
    setCreatingProjectId(project.id);
    try {
      const thread = await createThread(activeSpaceId, session, { project_id: project.id, title: projectBotName(project), thread_tier: "tier_4_scratchpad" });
      router.push(botChatHref(product.slug, project.id, thread.id, { panel }));
    } catch {
      setLoadError(true);
      setCreatingProjectId(null);
    }
  }

  const openThread = (botId: string | undefined, threadId: string, panel?: "crons") => {
    router.push(botId
      ? botChatHref(product.slug, botId, threadId, { panel })
      : `/p/${product.slug}/threads/${encodeURIComponent(threadId)}${panel ? `?panel=${encodeURIComponent(panel)}` : ""}`);
  };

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
    <LivePage className="lp-bots">
      <LivePageHeader
        title="Bots"
        sub={!loading && !loadError && projects.length > 0
          ? `${botProjects.filter((project) => project.role !== "space").length} bot${botProjects.filter((project) => project.role !== "space").length === 1 ? "" : "s"}${projects.some((project) => project.role === "space") ? ", 1 space bot" : ""}, ${groupThreads.length} group${groupThreads.length === 1 ? "" : "s"}`
          : "Bots handle a job inside this Space. Each bot has its own chats, knowledge, permissions, and workspace."}
        actions={<>
          <LiveChips<BotsFilter>
            label="Filter bots"
            value={filter}
            onChange={setFilter}
            options={[
              { key: "all", label: "All" },
              { key: "mine", label: "Mine" },
              { key: "groups", label: "Groups" },
              { key: "paused", label: pausedCount ? `Paused · ${pausedCount}` : "Paused" },
            ]}
          />
          {/* A new Bot is a new Project (one Bot per Project); creation lives on the projects list. */}
          <button type="button" className="lp-btn lp-btn-primary" onClick={() => router.push(`/p/${product.slug}/projects/all`)}>
            <LiveIcon name="plus" size={16} />
            New bot
          </button>
        </>}
      />
      <p role="note" className="lp-note">
        Bots handle a job inside this Space. Each bot has its own chats, knowledge, permissions, and workspace. Bots use the same planner and worker system as the Space bot, with their own tools and workspace. Customer-facing channel handlers are separate extensions and never open owner or group chats.
      </p>

      {!loading && !loadError && filter === "all" && stewardReviews.length > 0 && (
        <section aria-labelledby="portfolio-review-title" className="settings-block" style={{ padding: 14, marginBottom: 16 }}>
          <div id="portfolio-review-title" style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Bot health signals</div>
          <p style={{ margin: "0 0 10px", color: "var(--text3)", fontSize: 12 }}>
            Signals from bot activity, routine failures, blocked work, and external extension health. They are advisory only. Owner/admin review choices are recorded against current evidence; no bot or extension is paused or deleted.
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
                  <Button variant="secondary" onClick={() => router.push(botHref(product.slug, review.project_id))}>Review bot</Button>
                </div>
                {canDecideReviews && <label style={{ display: "grid", gap: 4, flexBasis: "100%", fontSize: 11, color: "var(--text3)" }}>
                  Review note (optional)
                  <textarea
                    value={reviewNotes[review.review_key] ?? ""}
                    maxLength={240}
                    rows={2}
                    aria-label={`Review note for ${review.project_name}`}
                    placeholder="Record why this bot still needs attention or may be obsolete."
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
          {filter !== "groups" && <section aria-labelledby="bots-roster-title">
            <h2 id="bots-roster-title" className="lp-label lp-cl-section-title">Bots</h2>
            {botProjects.filter(matchesFilter).length === 0 && botProjects.length === 0 ? (
              <p className="lp-note">No bots yet.</p>
            ) : (
              <div className="lp-grid lp-grid-3">
                {botProjects.filter(matchesFilter).map((project) => {
                  const name = projectBotName(project);
                  const id = project.default_agent_id!;
                  const description = agentById.get(id)?.description ?? agentById.get(id.replace(/^[^:]*:/, ""))?.description;
                  const latest = latestThreadByProject.get(project.id);
                  const color = botColor(project.id);
                  const nextJob = scheduledJobs
                    .filter((job) => job.project_id === project.id && job.enabled && job.next_run_at != null)
                    .sort((a, b) => a.next_run_at! - b.next_run_at!)[0];
                  return (
                    <article key={project.id} className="lp-card lp-cl-bot-card" style={{ ["--lp-bot" as string]: color.hex, ["--lp-bot-rgb" as string]: color.rgb }}>
                      <div className="lp-cl-bot-head">
                        <LiveBotAvatar id={project.id} name={name} size={40} />
                        <div className="lp-row-text">
                          <strong>{name}</strong>
                          <span>{project.role === "space" ? "Space bot" : project.name}</span>
                        </div>
                        {project.bot_paused
                          ? <LivePill tone="muted">Paused</LivePill>
                          : latest
                            ? <LivePill tone="good">Active {relativeTime(latest.updated_at)}</LivePill>
                            : <LivePill tone="muted">Idle</LivePill>}
                      </div>
                      <p className="lp-cl-bot-desc">{description ?? "Bot"}</p>
                      <div className="lp-cl-bot-meta">
                        {nextJob ? `Next: ${nextJob.name} · ${relativeTime(new Date(nextJob.next_run_at!).toISOString())}` : latest ? `Last chat ${relativeTime(latest.updated_at)}` : "No activity yet"}
                      </div>
                      <div className="lp-cl-bot-actions">
                        <button type="button" className="lp-btn lp-btn-primary lp-btn-sm" disabled={creatingProjectId !== null} onClick={() => void startBotThread(project)}>Chat</button>
                        <button type="button" className="lp-btn lp-btn-sm" onClick={() => router.push(project.role === "space" ? `/p/${product.slug}/dashboard/assistant` : botHref(product.slug, project.id))}>Settings</button>
                      </div>
                    </article>
                  );
                })}
                {filter === "all" && (
                  <button type="button" className="lp-cl-hire" onClick={() => router.push(`/p/${product.slug}/projects/all`)}>
                    <span className="lp-cl-hire-icon" aria-hidden="true"><LiveIcon name="plus" size={18} /></span>
                    <strong>Hire a new bot</strong>
                    <span>Give it one job, a private workspace, tools and chats.</span>
                  </button>
                )}
                {filter !== "all" && botProjects.filter(matchesFilter).length === 0 && (
                  <p className="lp-note">{filter === "paused" ? "No paused bots." : "No bots owned by you."}</p>
                )}
              </div>
            )}
          </section>}

          {(filter === "all" || filter === "groups") && <section aria-labelledby="bots-groups-title" className="lp-card lp-cl-groups">
            <div className="lp-card-head">
              <div style={{ minWidth: 0 }}>
                <h2 id="bots-groups-title" className="lp-card-title">Group chats</h2>
                <div className="lp-card-sub">Bots from different owners working together</div>
              </div>
              <div className="lp-card-actions"><Button variant="secondary" onClick={openGroupDialog}>New group</Button></div>
            </div>
            {canDecideReviews && <section aria-label="Space-admin group membership oversight" className="settings-block" style={{ padding: 14, marginBottom: 12 }}>
              <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 4 }}>Space-admin membership controls</div>
              <p style={{ fontSize: 11.5, color: "var(--text3)", margin: "0 0 8px" }}>This view shows membership metadata only. Removing a bot revokes its future access; group conversations stay private to their owners and members.</p>
              {adminGroupLoadError ? <p role="alert" style={{ fontSize: 12, color: "var(--text3)", margin: 0 }}>Group membership metadata is unavailable. Refresh the page and try again.</p> : adminGroupMemberships.length === 0 ? <p style={{ fontSize: 12, color: "var(--text3)", margin: 0 }}>No active or pending guest memberships to manage.</p> : <div style={{ display: "grid", gap: 7 }}>
                {adminGroupMemberships.map((membership) => <div key={`${membership.thread_id}:${membership.bot_id}`} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap", borderTop: "1px solid var(--border)", paddingTop: 7 }}>
                  <span style={{ fontSize: 12, color: "var(--text2)" }}><strong>{membership.bot_name}</strong> in a group hosted by <strong>{membership.host_bot_name}</strong> · {membership.status}{membership.accepted_preset ? ` · ${membership.accepted_preset.replaceAll("_", " ")}` : ""}</span>
                  <Button variant="ghost" disabled={groupActionId !== null} onClick={() => void removeAdminManagedGroupBot(membership)}>
                    {groupActionId === `admin:${membership.thread_id}:${membership.bot_id}` ? "Removing…" : "Remove bot"}
                  </Button>
                </div>)}
              </div>}
              {groupError && <p role="alert" style={{ color: "#dc2626", fontSize: 12, margin: "8px 0 0" }}>{groupError}</p>}
            </section>}
            {canDecideReviews && <section aria-label="Legacy bot sharing migration" className="settings-block" style={{ padding: 14, marginBottom: 12 }}>
              <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 4 }}>Legacy sharing migration</div>
              {legacySharingLoadError ? <p role="alert" style={{ fontSize: 11.5, color: "var(--text3)", margin: 0 }}>Migration status is unavailable. Refresh the page and try again.</p>
                : !legacySharingPreview ? <output aria-live="polite" style={{ display: "block", fontSize: 11.5, color: "var(--text3)", margin: 0 }}>Loading this Space’s migration status…</output>
                  : legacySharingPreview.legacy_sharing_retired
                    ? <output aria-live="polite" style={{ display: "block", fontSize: 11.5, color: "var(--text3)", margin: 0 }}>Legacy sharing was retired for this Space. Owner chats stay private; {legacySharingPreview.open_quarantine_records} unresolved quarantine record{legacySharingPreview.open_quarantine_records === 1 ? "" : "s"} remain in private admin metadata.</output>
                    : <>
                      <p style={{ fontSize: 11.5, color: "var(--text3)", margin: "0 0 8px" }}>
                        {legacySharingPreview.candidate_projects} shared/public bot{legacySharingPreview.candidate_projects === 1 ? "" : "s"} and {legacySharingPreview.candidate_legacy_group_chats} legacy group chat{legacySharingPreview.candidate_legacy_group_chats === 1 ? "" : "s"} remain. Conversion creates owner-approved, read-only group invitations; ambiguous records are quarantined without exposing identities here.
                      </p>
                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        {(legacySharingPreview.candidate_projects > 0 || legacySharingPreview.candidate_legacy_group_chats > 0) && <Button variant="secondary" disabled={legacySharingAction} onClick={() => void runLegacySharingAction("convert")}>
                          {legacySharingAction ? "Working…" : "Convert up to 20 records"}
                        </Button>}
                        {legacySharingPreview.candidate_projects === 0 && legacySharingPreview.candidate_legacy_group_chats === 0 && <Button variant="secondary" disabled={legacySharingAction} onClick={() => void runLegacySharingAction("retire")}>
                          {legacySharingAction ? "Retiring…" : "Retire legacy sharing"}
                        </Button>}
                      </div>
                      <p style={{ fontSize: 11, color: "var(--text3)", margin: "8px 0 0" }}>
                        Ready: {legacySharingPreview.ready_projects} bots, {legacySharingPreview.ready_legacy_group_chats} groups · {legacySharingPreview.open_quarantine_records} unresolved private quarantine record{legacySharingPreview.open_quarantine_records === 1 ? "" : "s"}
                      </p>
                      {legacySharingError && <p role="alert" style={{ color: "#dc2626", fontSize: 12, margin: "8px 0 0" }}>{legacySharingError}</p>}
                    </>}
            </section>}
            {groupOpen && (
              <div role="dialog" aria-label="New bot group" className="settings-block" style={{ padding: 14, marginBottom: 12, display: "grid", gap: 10 }}>
                <label style={{ display: "grid", gap: 4, fontSize: 12, color: "var(--text3)" }}>
                  Group name
                  <input value={groupName} maxLength={80} onChange={(event) => setGroupName(event.target.value)} placeholder="Launch crew"
                    style={{ background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 6, padding: "8px 10px", font: "inherit", fontSize: 13 }} />
                </label>
                <label style={{ display: "grid", gap: 4, fontSize: 12, color: "var(--text3)" }}>
                  Host bot
                  <select value={groupHostBotId} onChange={(event) => { setGroupHostBotId(event.target.value); setGroupPoolEnabled(false); setGroupMembers((current) => current.filter((id) => id !== event.target.value)); }}
                    style={{ background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 6, padding: "8px 10px", font: "inherit", fontSize: 13 }}>
                    {ownedGroupCandidates.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}
                  </select>
                </label>
                <div style={{ display: "grid", gap: 4 }}>
                  <label style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 12, color: groupHostHasDailyCap ? "var(--text2)" : "var(--text3)" }}>
                    <input type="checkbox" checked={groupPoolEnabled && groupHostHasDailyCap} disabled={!groupHostHasDailyCap} onChange={(event) => setGroupPoolEnabled(event.target.checked)} />
                    Use the host bot’s daily spend cap for platform-paid group mentions
                  </label>
                  <p style={{ margin: 0, paddingLeft: 22, fontSize: 11.5, color: "var(--text3)" }}>
                    {groupHostHasDailyCap
                      ? "For platform-paid runs, this cap is shared with the host bot’s other runs. If it is exhausted, the caller’s plan is used and its quota still applies. BYOK runs continue to use the caller’s key."
                      : "Set a positive daily spend cap on the host bot to enable this for platform-paid runs. Those runs still use the caller’s plan quota; BYOK runs use the caller’s key."}
                  </p>
                </div>
                <fieldset style={{ border: 0, margin: 0, padding: 0, display: "grid", gap: 6 }}>
                  <legend style={{ fontSize: 12, color: "var(--text3)", marginBottom: 4 }}>Invite guest bots (up to four) · {groupMembers.length} selected</legend>
                  {groupCandidates.filter((candidate) => candidate.id !== groupHostBotId).length === 0 && <span style={{ fontSize: 12, color: "var(--text3)" }}>No other bot in this Space is available to invite.</span>}
                  {groupCandidates.filter((candidate) => candidate.id !== groupHostBotId).map((candidate) => (
                    <label key={candidate.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                      <input type="checkbox" checked={groupMembers.includes(candidate.id)} disabled={!groupMembers.includes(candidate.id) && groupMembers.length >= 4} onChange={() => toggleMember(candidate.id)} />
                      <BotAvatar id={candidate.id} name={candidate.name} size={22} />
                      {candidate.name}{candidate.owned_by_viewer && <span style={{ color: "var(--text3)" }}>· Yours</span>}
                    </label>
                  ))}
                </fieldset>
                <label style={{ display: "grid", gap: 4, fontSize: 12, color: "var(--text3)" }}>
                  Requested guest access
                  <select value={groupPreset} onChange={(event) => setGroupPreset(event.target.value as BotGroupAccessPreset)}
                    style={{ background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 6, padding: "8px 10px", font: "inherit", fontSize: 13 }}>
                    <option value="read_only">Read only</option>
                    <option value="shared_files">Add to shared group files</option>
                    <option value="edit_named_target">Edit one named target</option>
                    <option value="full">Full group access</option>
                  </select>
                </label>
                {groupPreset === "edit_named_target" && <label style={{ display: "grid", gap: 4, fontSize: 12, color: "var(--text3)" }}>
                  Named shared target
                  <input value={groupTarget} maxLength={200} onChange={(event) => setGroupTarget(event.target.value)} placeholder="e.g. launch-site"
                    style={{ background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 6, padding: "8px 10px", font: "inherit", fontSize: 13 }} />
                </label>}
                <p style={{ margin: 0, fontSize: 11.5, color: "var(--text3)" }}>Each invited bot’s owner must accept. The owner can reduce the requested access before joining.</p>
                {groupError && <p role="alert" style={{ color: "#dc2626", fontSize: 12, margin: 0 }}>{groupError}</p>}
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <Button disabled={groupCreating || !groupHostBotId || groupMembers.length < 1 || groupMembers.length > 4 || (groupPreset === "edit_named_target" && !groupTarget.trim())} onClick={() => void createGroup()}>{groupCreating ? "Creating…" : "Create group and invite"}</Button>
                  <Button variant="ghost" disabled={groupCreating} onClick={() => setGroupOpen(false)}>Cancel</Button>
                </div>
              </div>
            )}
            {groupInvitations.length > 0 && <section aria-label="Bot group invitations" className="settings-block" style={{ padding: 14, marginBottom: 12 }}>
              <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Invitations for your bots</div>
              <div style={{ display: "grid", gap: 8 }}>
                {groupInvitations.map((invitation) => <div key={invitation.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 12, color: "var(--text2)" }}><strong>{invitation.title ?? "Bot group"}</strong> · for {botGroupNameById.get(invitation.member_bot_id) ?? "your bot"} · requests {invitation.requested_preset.replaceAll("_", " ")}{invitation.requested_target ? ` for ${invitation.requested_target}` : ""}</span>
                  <span style={{ display: "flex", gap: 6 }}>
                    <select aria-label={`Access for ${botGroupNameById.get(invitation.member_bot_id) ?? "invited bot"}`} value={acceptedGroupPresets[invitation.id] ?? invitation.requested_preset} onChange={(event) => setAcceptedGroupPresets((current) => ({ ...current, [invitation.id]: event.target.value as BotGroupAccessPreset }))}
                      style={{ background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 6, padding: "6px 8px", font: "inherit", fontSize: 12 }}>
                      {acceptedPresetOptions(invitation).map((preset) => <option key={preset} value={preset}>Accept {preset.replaceAll("_", " ")}</option>)}
                    </select>
                    <Button disabled={groupActionId !== null} onClick={() => void respondToInvitation(invitation, true)}>{groupActionId === invitation.id ? "Saving…" : "Accept"}</Button>
                    <Button variant="ghost" disabled={groupActionId !== null} onClick={() => void respondToInvitation(invitation, false)}>Decline</Button>
                  </span>
                </div>)}
              </div>
            </section>}
            {ownershipTransfers.length > 0 && <section aria-label="Bot ownership offers" className="settings-block" style={{ padding: 14, marginBottom: 12 }}>
              <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Bot ownership offers</div>
              <div style={{ display: "grid", gap: 8 }}>
                {ownershipTransfers.map((transfer) => {
                  const memberName = spaceMembers.find((member) => member.end_user_id === (transfer.direction === "incoming" ? transfer.from_user_id : transfer.to_user_id))?.display_name?.trim() || "a Space member";
                  return <div key={transfer.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 12, color: "var(--text2)" }}>{transfer.direction === "incoming"
                      ? <>Accept ownership of <strong>{transfer.bot_name}</strong> from {memberName}? Existing owner chats stay private to their creator, and accepted guest groups must invite the bot again.</>
                      : <>Ownership offer for <strong>{transfer.bot_name}</strong> is waiting for {memberName}.</>}</span>
                    <span style={{ display: "flex", gap: 6 }}>
                      {transfer.direction === "incoming" ? <>
                        <Button disabled={ownershipActionId !== null} onClick={() => void respondToOwnershipTransfer(transfer, "accept")}>{ownershipActionId === transfer.id ? "Saving…" : "Accept ownership"}</Button>
                        <Button variant="ghost" disabled={ownershipActionId !== null} onClick={() => void respondToOwnershipTransfer(transfer, "decline")}>Decline</Button>
                      </> : <Button variant="ghost" disabled={ownershipActionId !== null} onClick={() => void respondToOwnershipTransfer(transfer, "cancel")}>{ownershipActionId === transfer.id ? "Canceling…" : "Cancel offer"}</Button>}
                    </span>
                  </div>;
                })}
              </div>
            </section>}
            {ownershipError && <p role="alert" style={{ color: "#dc2626", fontSize: 12, margin: "0 0 8px" }}>{ownershipError}</p>}
            {groupError && !groupOpen && <p role="alert" style={{ color: "#dc2626", fontSize: 12, margin: "0 0 8px" }}>{groupError}</p>}
            {groupThreads.length === 0 ? (
              <p style={{ color: "var(--text3)", fontSize: 12.5, margin: 0 }}>No groups yet. Create a group hosted by one bot and invite other bots.</p>
            ) : (
              <div className="grid-3">
                {groupThreads.map((thread) => {
                  const members = thread.bot_group_members ?? (thread.group_project_ids ?? []).map((id) => ({ bot_id: id, role: "guest" as const, status: "accepted" as const }));
                  const ownBotIds = thread.viewer_group_bot_ids ?? [];
                  const isHostOwner = ownBotIds.includes(thread.group_host_bot_id ?? "");
                  return (
                    <Card key={thread.id}>
                      <button type="button" onClick={() => openThread(thread.viewer_group_bot_ids?.[0] ?? thread.group_host_bot_id ?? thread.project_id ?? undefined, thread.id)} aria-label={`Open group ${thread.title ?? "Bot group"}`}
                        style={{ all: "unset", cursor: "pointer", display: "grid", gap: 8, width: "100%" }}>
                        <CardTitle>{thread.title ?? "Bot group"}</CardTitle>
                        <span style={{ display: "flex", alignItems: "center" }}>
                          {members.map((member, index) => <span key={member.bot_id} style={{ marginLeft: index === 0 ? 0 : -8 }}><BotAvatar id={member.bot_id} name={projects.find((item) => item.id === member.bot_id)?.name ?? "Bot"} size={28} ring /></span>)}
                        </span>
                        <span style={{ fontSize: 11.5, color: "var(--text3)" }}>{members.map((member) => `${botGroupNameById.get(member.bot_id) ?? projects.find((item) => item.id === member.bot_id)?.name ?? "Bot"}${member.status === "pending" ? " (invited)" : ""}`).join(", ")} · updated {relativeTime(thread.updated_at)}</span>
                      </button>
                      {members.filter((member) => member.role === "guest" && (isHostOwner || ownBotIds.includes(member.bot_id))).map((member) => (
                        <Button key={member.bot_id} variant="ghost" disabled={groupActionId !== null} onClick={() => void updateGroupMember(thread, member.bot_id, isHostOwner)}>
                          {groupActionId === `${thread.id}:${member.bot_id}` ? "Saving…" : isHostOwner ? `Remove ${botGroupNameById.get(member.bot_id) ?? "guest bot"}` : "Leave group"}
                        </Button>
                      ))}
                    </Card>
                  );
                })}
              </div>
            )}
          </section>}
          {filter !== "groups" && <h2 className="lp-label lp-cl-section-title">Your bots</h2>}
        </>
      )}

      {loading ? (
        <LiveCard><output className="lp-empty">Loading bots…</output></LiveCard>
      ) : loadError ? (
        <div role="alert" style={{ display: "flex", alignItems: "center", gap: 12, color: "#dc2626", fontSize: 13 }}>
          <span>Couldn’t load bots or open a chat.</span>
          <Button variant="secondary" onClick={() => void refresh()}>Retry</Button>
        </div>
      ) : projects.length === 0 ? (
        <div className="settings-block" style={{ padding: 16 }}>
          <CardTitle>No bots yet</CardTitle>
          <CardDesc>Create a bot to give it one job, a private workspace, tools, settings, and chats.</CardDesc>
          <Button style={{ marginTop: 12 }} onClick={() => router.push(`/p/${product.slug}/projects/all`)}>Create a bot</Button>
        </div>
      ) : filter === "groups" ? null : (
        <div className="grid-3">
          {projects.filter(matchesFilter).map((project) => {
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
                    <CardTitle><span className="lp-cl-inline-avatar"><LiveBotAvatar id={project.id} name={project.name} size={22} /></span>{project.name}</CardTitle>
                    <div style={{ fontSize: 11, color: "var(--text3)", marginTop: 3 }}>{project.role === "space" ? "Space bot · Shared Space assistant · Chats are private to you" : "Bot · Private to you"}</div>
                  </div>
                  <span className="badge badge-blue">{project.role === "space" ? "Space" : "Planner"}</span>
                </div>
                <CardDesc>{project.role === "space"
                  ? "Space assistant. Chats are private to you."
                  : `${planner?.name ?? "Bot"}${project.description ? ` · ${project.description}` : ""}`}</CardDesc>
                <div style={{ minHeight: 34, fontSize: 11.5, color: "var(--text3)", margin: "10px 0" }}>
                  {latestThread ? `Last chat activity ${relativeTime(latestThread.updated_at)}` : "No chats yet"}
                </div>
                <div style={{ minHeight: 30, fontSize: 11.5, color: "var(--text3)", marginBottom: 10 }}>
                  {nextRoutine
                    ? `Next routine: ${nextRoutine.name} · ${relativeTime(new Date(nextRoutine.next_run_at!).toISOString())}`
                    : projectJobs.length > 0
                      ? `${projectJobs.length} routine${projectJobs.length === 1 ? "" : "s"} paused`
                      : "No proactive routine set"}
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {latestThread && <Button variant="secondary" onClick={() => openThread(project.id, latestThread.id)}>Continue</Button>}
                  <Button variant="secondary" disabled={creatingProjectId !== null} onClick={() => latestThread ? openThread(project.id, latestThread.id, "crons") : void startThread(project, "crons")}>Routines</Button>
                  <Button disabled={creatingProjectId !== null} onClick={() => void startThread(project)}>
                    {isCreating ? "Opening…" : latestThread ? "New chat" : "Chat with bot"}
                  </Button>
                  <Button variant="ghost" onClick={() => router.push(project.role === "space" ? `/p/${product.slug}/dashboard/assistant` : botHref(product.slug, project.id))}>{project.role === "space" ? "Space bot settings" : "Bot settings"}</Button>
                </div>
                {project.role !== "space" && groupCandidates.some((candidate) => candidate.id === project.id && candidate.owned_by_viewer) && <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                  <select aria-label={`New owner for ${project.name}`} value={transferRecipientByBot[project.id] ?? ""} onChange={(event) => setTransferRecipientByBot((current) => ({ ...current, [project.id]: event.target.value }))}
                    style={{ minWidth: 180, background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 6, padding: "7px 9px", font: "inherit", fontSize: 12 }}>
                    <option value="">Choose a Space member</option>
                    {spaceMembers.filter((member) => member.status === "active" && member.end_user_id !== project.created_by).map((member) => <option key={member.end_user_id} value={member.end_user_id}>{member.display_name?.trim() || "Space member"}</option>)}
                  </select>
                  <Button variant="ghost" disabled={ownershipActionId !== null || !transferRecipientByBot[project.id]} onClick={() => void offerBotTransfer(project)}>{ownershipActionId === project.id ? "Sending…" : "Offer ownership"}</Button>
                </div>}
              </Card>
            );
          })}
        </div>
      )}
    </LivePage>
  );
}
