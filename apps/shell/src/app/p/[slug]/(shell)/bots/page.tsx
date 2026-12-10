"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useActiveSpace } from "@/lib/active-space-context";
import { useProduct } from "@/lib/product-context";
import { useSessionCredentials } from "@/lib/auth-provider";
import { acceptBotGroupInvitation, actOnBotOwnershipTransfer, convertLegacyBotSharing, createBotGroup, createThread, declineBotGroupInvitation, inviteBotToGroup, leaveBotGroup, listAgentDefinitions, listApprovals, listBotGroupCandidates, listBotGroupInvitations, listBotOwnershipTransfers, listMySpaces, listProjectStewardReviews, listProjects, listScheduledJobs, listSpaceManagedBotGroupMemberships, listSpaceMembers, listThreads, previewLegacyBotSharing, removeBotFromGroup, requestBotOwnershipTransfer, recordProjectStewardDecision, retireLegacyBotSharing, type AgentDefinitionSummary, type BotGroupAccessPreset, type BotGroupCandidate, type BotGroupInvitation, type BotOwnershipTransfer, type LegacyBotSharingPreview, type PendingApproval, type Project, type ProjectStewardReview, type ScheduledJob, type SpaceManagedBotGroupMembership, type SpaceMember, type ThreadSummary } from "@/lib/api";
import { relativeTime } from "@/lib/relativeTime";
import { canManageSpaceSettings } from "@/lib/roles";
import { botChatHref, botHref } from "@/lib/bot-routes";
import { botColor } from "@/lib/bot-color";
import "@/app/live-pages.css";
import "@/app/live-bots.css";
import { LiveProjectAvatar } from "@/components/live/LivePage";
import { LiveIcon } from "@/components/live/icons";
import { subscribeLiveRun } from "@/lib/live-run-bus";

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
  const [approvals, setApprovals] = React.useState<PendingApproval[]>([]);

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
      listApprovals(activeSpaceId, session).then(setApprovals).catch(() => setApprovals([]));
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


  // Steps of a bot's open run, published by its chat while it runs (same source as the sidebar).
  const [liveRuns, setLiveRuns] = React.useState<Record<string, string[]>>({});
  React.useEffect(() => subscribeLiveRun((snapshot) => setLiveRuns((current) => {
    const steps = snapshot.running ? snapshot.steps ?? [] : [];
    if ((current[snapshot.botId] ?? []).join("\n") === steps.join("\n")) return current;
    const next = { ...current };
    if (steps.length) next[snapshot.botId] = steps;
    else delete next[snapshot.botId];
    return next;
  })), []);

  const projectBotName = React.useCallback((project: Project) => {
    const id = project.default_agent_id;
    return (id && (agentById.get(id)?.name ?? agentById.get(id.replace(/^[^:]*:/, ""))?.name)) || `${project.name} Bot`;
  }, [agentById]);
  // Every active Project is a bot (the sidebar lists them all); a bot without a default agent still
  // chats through its Project, so it must not be hidden here.
  const botProjects = projects;
  const projectById = React.useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects]);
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

  // A bot's page sends "New group chat" here as ?new_group=<bot id>: open the dialog with that
  // bot as host once the candidates have loaded.
  const pendingNewGroup = React.useRef<string | null>(null);
  React.useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const requested = params.get("new_group");
    if (requested === null) return;
    pendingNewGroup.current = requested;
    params.delete("new_group");
    const query = params.toString();
    window.history.replaceState({}, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
  }, []);
  React.useEffect(() => {
    const requested = pendingNewGroup.current;
    if (requested === null || loading) return;
    pendingNewGroup.current = null;
    setFilter("all");
    openGroupDialog(requested);
    window.requestAnimationFrame(() => document.getElementById("bots-groups-title")?.scrollIntoView({ block: "start", behavior: "smooth" }));
    // openGroupDialog reads the loaded candidates; it runs once, after the first load finishes.
    // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  }, [loading]);

  function openGroupDialog(hostId?: string) {
    setGroupName("");
    setGroupHostBotId((hostId && ownedGroupCandidates.some((candidate) => candidate.id === hostId) ? hostId : null) ?? ownedGroupCandidates[0]?.id ?? "");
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
    let result: Awaited<ReturnType<typeof createBotGroup>>;
    try {
      result = await createBotGroup(activeSpaceId, session, { hostBotId: groupHostBotId, title: groupName.trim() || "Bot group", poolEnabled: groupPoolEnabled && groupHostHasDailyCap });
    } catch (error) {
      setGroupError(error instanceof Error && error.message ? `Couldn’t create the group: ${error.message}` : "Couldn’t create the group. Try again.");
      setGroupCreating(false);
      return;
    }
    try {
      for (const memberBotId of groupMembers) {
        await inviteBotToGroup(activeSpaceId, result.thread.id, session, {
          memberBotId, requestedPreset: groupPreset,
          ...(groupPreset === "edit_named_target" ? { requestedTarget: groupTarget.trim() } : {}),
        });
      }
      router.push(botChatHref(product.slug, groupHostBotId, result.thread.id, { group_created: groupMembers.length }));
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


  // ── Live plan Bots board (LPBots / MBots) ──────────────────────────────────────────────────
  const weekAgo = Date.now() - 7 * 86_400_000;
  const threadProject = new Map(threads.map((thread) => [thread.id, thread.project_id]));
  const pendingByProject = new Map<string, number>();
  for (const approval of approvals) {
    const projectId = threadProject.get(approval.session_id);
    if (projectId) pendingByProject.set(projectId, (pendingByProject.get(projectId) ?? 0) + 1);
  }
  const chatsThisWeek = (projectId: string) =>
    threads.filter((thread) => thread.project_id === projectId && new Date(thread.updated_at).getTime() >= weekAgo).length;
  const ownerLabel = (project: Project) => {
    if (session && project.created_by === session.endUserId) return "owner you";
    const member = spaceMembers.find((item) => item.end_user_id === project.created_by);
    return member?.display_name?.trim() ? `owner ${member.display_name.trim()}` : null;
  };
  const nextJobFor = (projectId: string) => scheduledJobs
    .filter((job) => job.project_id === projectId && job.enabled && job.next_run_at != null)
    .sort((a, b) => a.next_run_at! - b.next_run_at!)[0];
  const regularBots = botProjects.filter((project) => project.role !== "space");
  const spaceBot = projects.find((project) => project.role === "space");
  const visibleBots = regularBots.filter(matchesFilter);
  const showGroups = filter === "all" || filter === "groups";
  const hasManagement = stewardReviews.length > 0 || canDecideReviews || groupInvitations.length > 0 || ownershipTransfers.length > 0 || projects.length > 0;
  const moreOpenByDefault = groupInvitations.length > 0 || ownershipTransfers.some((transfer) => transfer.direction === "incoming");
  const hireHref = `/p/${product.slug}/projects/all`;
  const FILTERS: Array<{ key: BotsFilter; label: string }> = [
    { key: "all", label: "All" },
    { key: "mine", label: "Mine" },
    { key: "groups", label: "Groups" },
    { key: "paused", label: pausedCount ? `Paused · ${pausedCount}` : "Paused" },
  ];

  return (
    <div className="page-view lp-page lp-bx">
      <div className="lp-bx-inner">
        <header className="lp-bx-head">
          <h1>Bots</h1>
          <span className="lp-bx-tagline">
            {loading ? "Loading…" : `${regularBots.length} bot${regularBots.length === 1 ? "" : "s"}${spaceBot ? ", 1 space bot" : ""}, ${groupThreads.length} group${groupThreads.length === 1 ? "" : "s"}`}
          </span>
          <div className="lp-bx-actions">
            <div className="lp-bx-chips" role="group" aria-label="Filter bots">
              {FILTERS.map((option) => (
                <button key={option.key} type="button" className="lp-bx-chip" aria-pressed={filter === option.key} onClick={() => setFilter(option.key)}>
                  {option.label}
                </button>
              ))}
            </div>
            <button type="button" className="lp-bx-btn lp-bx-btn-dark" onClick={() => router.push(hireHref)}>
              <LiveIcon name="plus" size={16} />
              Hire a bot
            </button>
          </div>
        </header>

        {loading ? (
          <div className="lp-bx-card lp-bx-empty" role="status">Loading bots…</div>
        ) : loadError ? (
          <div className="lp-bx-card lp-bx-alert" role="alert">
            <span>Couldn’t load bots or open a chat.</span>
            <button type="button" className="lp-bx-btn" onClick={() => void refresh()}>Retry</button>
          </div>
        ) : (
          <>
            {filter !== "groups" && (
              <section className="lp-bx-grid" aria-label="Bots">
                {filter === "all" && spaceBot && (() => {
                  const name = projectBotName(spaceBot);
                  const latest = latestThreadByProject.get(spaceBot.id);
                  return (
                    <article
                      key={spaceBot.id}
                      className="lp-bx-card lp-bx-bot"
                      style={{ ["--lp-bot" as string]: botColor(spaceBot.id).hex, ["--lp-bot-rgb" as string]: botColor(spaceBot.id).rgb }}
                    >
                      <div className="lp-bx-bot-head">
                        <LiveProjectAvatar project={spaceBot} name={name} size={48} />
                        <span className="lp-bx-bot-name">
                          <strong>{name}</strong>
                          <span>Space bot · private chats for everyone</span>
                        </span>
                        <div className="lp-bx-bot-actions">
                          <button type="button" className="lp-bx-btn lp-bx-btn-dark" aria-label={`Chat with ${name}`} title="Chat" disabled={creatingProjectId !== null} onClick={() => void startBotThread(spaceBot)}>
                            <LiveIcon name="chat" size={18} />
                          </button>
                          <button type="button" className="lp-bx-btn" aria-label={`${name} settings`} title="Settings" onClick={() => router.push(`/p/${product.slug}/dashboard/assistant`)}>
                            <LiveIcon name="gear" size={18} />
                          </button>
                        </div>
                      </div>
                      <div className="lp-bx-work">
                        <span className="lp-bx-work-label">{latest ? `${latest.title?.trim() || "Untitled chat"} · ${relativeTime(latest.updated_at)}` : "Knows the whole business"}</span>
                      </div>
                    </article>
                  );
                })()}
                {visibleBots.map((project) => {
                  const name = projectBotName(project);
                  const color = botColor(project.id);
                  const latest = latestThreadByProject.get(project.id);
                  const pending = pendingByProject.get(project.id) ?? 0;
                  const nextJob = nextJobFor(project.id);
                  const steps = liveRuns[project.id] ?? [];
                  const recent = latest ? Date.now() - new Date(latest.updated_at).getTime() < 15 * 60_000 : false;
                  const status = project.bot_paused
                    ? "Paused"
                    : pending > 0
                      ? `${pending} to decide`
                      : steps.length > 0 || recent
                        ? "Working"
                        : "Idle";
                  const role = project.description?.trim() || project.name;
                  const owner = ownerLabel(project);
                  const workLabel = steps.length > 0
                    ? `${steps[steps.length - 1]} · step ${steps.length}`
                    : latest
                      ? `${latest.title?.trim() || "Untitled chat"} · ${relativeTime(latest.updated_at)}`
                      : nextJob
                        ? `Next: ${nextJob.name} · ${relativeTime(new Date(nextJob.next_run_at!).toISOString())}`
                        : "No work yet · start a chat to give it a job";
                  return (
                    <article
                      key={project.id}
                      className="lp-bx-card lp-bx-bot"
                      style={{ ["--lp-bot" as string]: color.hex, ["--lp-bot-rgb" as string]: color.rgb }}
                      title={owner ?? undefined}
                    >
                      <div className="lp-bx-bot-head">
                        <LiveProjectAvatar project={project} name={name} size={48} />
                        <span className="lp-bx-bot-name">
                          <strong>{name}</strong>
                          <span>{role} · {status}</span>
                        </span>
                        <div className="lp-bx-bot-actions">
                          <button type="button" className="lp-bx-btn lp-bx-btn-dark" aria-label={`Chat with ${name}`} title="Chat" disabled={creatingProjectId !== null} onClick={() => void startBotThread(project)}>
                            <LiveIcon name="chat" size={18} />
                          </button>
                          <button type="button" className="lp-bx-btn" aria-label={`${name} settings`} title="Settings" onClick={() => router.push(botHref(product.slug, project.id))}>
                            <LiveIcon name="gear" size={18} />
                          </button>
                        </div>
                      </div>
                      <div className="lp-bx-work">
                        <span className="lp-bx-work-label">{workLabel}</span>
                        {steps.length > 0 && (
                          <span className="lp-bx-work-bar" aria-hidden="true">
                            <span style={{ width: `${Math.min(100, Math.round((steps.length / (steps.length + 1)) * 100))}%` }} />
                          </span>
                        )}
                      </div>
                    </article>
                  );
                })}
                {filter === "all" && (
                  <button type="button" className="lp-bx-hire" onClick={() => router.push(hireHref)}>
                    <span className="lp-bx-hire-icon" aria-hidden="true"><LiveIcon name="plus" size={20} /></span>
                    <span className="lp-bx-hire-text">
                      <strong>Hire a new bot</strong>
                      <span>Describe the job. It gets its own chats, workspace and tools.</span>
                    </span>
                  </button>
                )}
                {filter !== "all" && visibleBots.length === 0 && (
                  <div className="lp-bx-card lp-bx-empty">{filter === "paused" ? "No paused bots." : "No bots owned by you."}</div>
                )}
                {filter === "all" && regularBots.length === 0 && !spaceBot && (
                  <div className="lp-bx-card lp-bx-empty">No bots yet. Hire one to give it a job.</div>
                )}
              </section>
            )}

            {showGroups && (
              <section className="lp-bx-card lp-bx-groups" aria-labelledby="bots-groups-title">
                <div className="lp-bx-groups-head">
                  <strong id="bots-groups-title">Group chats</strong>
                  <span>Bots from different owners working together</span>
                  <button type="button" className="lp-bx-link" onClick={() => openGroupDialog()}>New group →</button>
                </div>
                {groupOpen && (
                  <div role="dialog" aria-label="New bot group" className="lp-bx-dialog">
                    <label className="lp-bx-field">
                      Group name
                      <input value={groupName} maxLength={80} onChange={(event) => setGroupName(event.target.value)} placeholder="Launch crew" />
                    </label>
                    <label className="lp-bx-field">
                      Host bot
                      <select value={groupHostBotId} onChange={(event) => { setGroupHostBotId(event.target.value); setGroupPoolEnabled(false); setGroupMembers((current) => current.filter((id) => id !== event.target.value)); }}>
                        {ownedGroupCandidates.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}
                      </select>
                      {ownedGroupCandidates.length === 0 && <span className="lp-bx-muted">You need a bot of your own to host a group. Hire one first.</span>}
                    </label>
                    <label className="lp-bx-check">
                      <input type="checkbox" checked={groupPoolEnabled && groupHostHasDailyCap} disabled={!groupHostHasDailyCap} onChange={(event) => setGroupPoolEnabled(event.target.checked)} />
                      <span>
                        Use the host bot’s daily spend cap for platform-paid group mentions
                        <small>{groupHostHasDailyCap
                          ? "For platform-paid runs, this cap is shared with the host bot’s other runs. If it is exhausted, the caller’s plan is used and its quota still applies. BYOK runs continue to use the caller’s key."
                          : "Set a positive daily spend cap on the host bot to enable this for platform-paid runs. Those runs still use the caller’s plan quota; BYOK runs use the caller’s key."}</small>
                      </span>
                    </label>
                    <fieldset className="lp-bx-fieldset">
                      <legend>Invite guest bots (up to four) · {groupMembers.length} selected</legend>
                      {groupCandidates.filter((candidate) => candidate.id !== groupHostBotId).length === 0 && <span className="lp-bx-muted">No other bot in this Space is available to invite.</span>}
                      {groupCandidates.filter((candidate) => candidate.id !== groupHostBotId).map((candidate) => (
                        <label key={candidate.id} className="lp-bx-check">
                          <input type="checkbox" checked={groupMembers.includes(candidate.id)} disabled={!groupMembers.includes(candidate.id) && groupMembers.length >= 4} onChange={() => toggleMember(candidate.id)} />
                          <LiveProjectAvatar project={projectById.get(candidate.id)} id={candidate.id} name={candidate.name} size={22} />
                          <span>{candidate.name}{candidate.owned_by_viewer && <small className="lp-bx-inline"> · Yours</small>}</span>
                        </label>
                      ))}
                    </fieldset>
                    <label className="lp-bx-field">
                      Requested guest access
                      <select value={groupPreset} onChange={(event) => setGroupPreset(event.target.value as BotGroupAccessPreset)}>
                        <option value="read_only">Read only</option>
                        <option value="shared_files">Add to shared group files</option>
                        <option value="edit_named_target">Edit one named target</option>
                        <option value="full">Full group access</option>
                      </select>
                    </label>
                    {groupPreset === "edit_named_target" && <label className="lp-bx-field">
                      Named shared target
                      <input value={groupTarget} maxLength={200} onChange={(event) => setGroupTarget(event.target.value)} placeholder="e.g. launch-site" />
                    </label>}
                    <p className="lp-bx-muted">Each invited bot’s owner must accept. The owner can reduce the requested access before joining.</p>
                    {groupError && <p role="alert" className="lp-bx-error">{groupError}</p>}
                    <div className="lp-bx-row-actions">
                      <button type="button" className="lp-bx-btn lp-bx-btn-dark" disabled={groupCreating || !groupHostBotId || groupMembers.length < 1 || groupMembers.length > 4 || (groupPreset === "edit_named_target" && !groupTarget.trim())} onClick={() => void createGroup()}>{groupCreating ? "Creating…" : "Create group and invite"}</button>
                      <button type="button" className="lp-bx-btn" disabled={groupCreating} onClick={() => setGroupOpen(false)}>Cancel</button>
                    </div>
                  </div>
                )}
                {groupError && !groupOpen && <p role="alert" className="lp-bx-error">{groupError}</p>}
                {groupThreads.length === 0 ? (
                  <p className="lp-bx-muted lp-bx-groups-empty">No groups yet. Create a group hosted by one bot and invite other bots.</p>
                ) : (
                  <div className="lp-bx-group-grid">
                    {groupThreads.map((thread) => {
                      const members = thread.bot_group_members ?? (thread.group_project_ids ?? []).map((id) => ({ bot_id: id, role: "guest" as const, status: "accepted" as const }));
                      const ownBotIds = thread.viewer_group_bot_ids ?? [];
                      const isHostOwner = ownBotIds.includes(thread.group_host_bot_id ?? "");
                      const memberName = (botId: string) => botGroupNameById.get(botId) ?? projects.find((item) => item.id === botId)?.name ?? "Bot";
                      return (
                        <div key={thread.id} className="lp-bx-group">
                          <button type="button" className="lp-bx-group-open" onClick={() => openThread(thread.viewer_group_bot_ids?.[0] ?? thread.group_host_bot_id ?? thread.project_id ?? undefined, thread.id)} aria-label={`Open group ${thread.title ?? "Bot group"}`}>
                            <span className="lp-bx-stack">
                              {members.slice(0, 3).map((member) => <LiveProjectAvatar key={member.bot_id} project={projectById.get(member.bot_id)} id={member.bot_id} name={memberName(member.bot_id)} size={24} />)}
                            </span>
                            <span className="lp-bx-group-text">
                              <strong>{thread.title ?? "Bot group"}</strong>
                              <span>{members.length} bot{members.length === 1 ? "" : "s"}{members.some((member) => member.status === "pending") ? " · invites pending" : ""} · {relativeTime(thread.updated_at)}</span>
                            </span>
                          </button>
                          {members.filter((member) => member.role === "guest" && (isHostOwner || ownBotIds.includes(member.bot_id))).map((member) => (
                            <button key={member.bot_id} type="button" className="lp-bx-mini" disabled={groupActionId !== null} onClick={() => void updateGroupMember(thread, member.bot_id, isHostOwner)}>
                              {groupActionId === `${thread.id}:${member.bot_id}` ? "Saving…" : isHostOwner ? `Remove ${memberName(member.bot_id)}` : "Leave group"}
                            </button>
                          ))}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {hasManagement && (
              <details className="lp-more lp-bx-more" open={moreOpenByDefault}>
                <summary>
                  <span>More bot controls</span>
                  <small>
                    {[
                      groupInvitations.length ? `${groupInvitations.length} invitation${groupInvitations.length === 1 ? "" : "s"}` : null,
                      ownershipTransfers.length ? `${ownershipTransfers.length} ownership offer${ownershipTransfers.length === 1 ? "" : "s"}` : null,
                      stewardReviews.length ? `${stewardReviews.length} health signal${stewardReviews.length === 1 ? "" : "s"}` : null,
                    ].filter(Boolean).join(" · ") || "Routines, ownership and admin controls"}
                  </small>
                </summary>

                {groupInvitations.length > 0 && <section aria-label="Bot group invitations" className="lp-bx-sub">
                  <h3>Invitations for your bots</h3>
                  {groupInvitations.map((invitation) => <div key={invitation.id} className="lp-bx-line">
                    <span><strong>{invitation.title ?? "Bot group"}</strong> · for {botGroupNameById.get(invitation.member_bot_id) ?? "your bot"} · requests {invitation.requested_preset.replaceAll("_", " ")}{invitation.requested_target ? ` for ${invitation.requested_target}` : ""}</span>
                    <span className="lp-bx-row-actions">
                      <select aria-label={`Access for ${botGroupNameById.get(invitation.member_bot_id) ?? "invited bot"}`} value={acceptedGroupPresets[invitation.id] ?? invitation.requested_preset} onChange={(event) => setAcceptedGroupPresets((current) => ({ ...current, [invitation.id]: event.target.value as BotGroupAccessPreset }))}>
                        {acceptedPresetOptions(invitation).map((preset) => <option key={preset} value={preset}>Accept {preset.replaceAll("_", " ")}</option>)}
                      </select>
                      <button type="button" className="lp-bx-btn lp-bx-btn-dark lp-bx-btn-sm" disabled={groupActionId !== null} onClick={() => void respondToInvitation(invitation, true)}>{groupActionId === invitation.id ? "Saving…" : "Accept"}</button>
                      <button type="button" className="lp-bx-btn lp-bx-btn-sm" disabled={groupActionId !== null} onClick={() => void respondToInvitation(invitation, false)}>Decline</button>
                    </span>
                  </div>)}
                </section>}

                {ownershipTransfers.length > 0 && <section aria-label="Bot ownership offers" className="lp-bx-sub">
                  <h3>Bot ownership offers</h3>
                  {ownershipTransfers.map((transfer) => {
                    const memberName = spaceMembers.find((member) => member.end_user_id === (transfer.direction === "incoming" ? transfer.from_user_id : transfer.to_user_id))?.display_name?.trim() || "a Space member";
                    return <div key={transfer.id} className="lp-bx-line">
                      <span>{transfer.direction === "incoming"
                        ? <>Accept ownership of <strong>{transfer.bot_name}</strong> from {memberName}? Existing owner chats stay private to their creator, and accepted guest groups must invite the bot again.</>
                        : <>Ownership offer for <strong>{transfer.bot_name}</strong> is waiting for {memberName}.</>}</span>
                      <span className="lp-bx-row-actions">
                        {transfer.direction === "incoming" ? <>
                          <button type="button" className="lp-bx-btn lp-bx-btn-dark lp-bx-btn-sm" disabled={ownershipActionId !== null} onClick={() => void respondToOwnershipTransfer(transfer, "accept")}>{ownershipActionId === transfer.id ? "Saving…" : "Accept ownership"}</button>
                          <button type="button" className="lp-bx-btn lp-bx-btn-sm" disabled={ownershipActionId !== null} onClick={() => void respondToOwnershipTransfer(transfer, "decline")}>Decline</button>
                        </> : <button type="button" className="lp-bx-btn lp-bx-btn-sm" disabled={ownershipActionId !== null} onClick={() => void respondToOwnershipTransfer(transfer, "cancel")}>{ownershipActionId === transfer.id ? "Canceling…" : "Cancel offer"}</button>}
                      </span>
                    </div>;
                  })}
                </section>}
                {ownershipError && <p role="alert" className="lp-bx-error">{ownershipError}</p>}

                {stewardReviews.length > 0 && (
                  <section aria-labelledby="portfolio-review-title" className="lp-bx-sub">
                    <h3 id="portfolio-review-title">Bot health signals</h3>
                    <p className="lp-bx-muted">Signals from bot activity, routine failures, blocked work, and external extension health. They are advisory only. Owner/admin review choices are recorded against current evidence; no bot or extension is paused or deleted.</p>
                    {decisionError && <p role="alert" className="lp-bx-error">Couldn’t save that review decision. Refresh and try again.</p>}
                    {stewardReviews.map((review) => (
                      <div key={`${review.project_id}:${review.recommendation}`} className="lp-bx-line lp-bx-line-wrap">
                        <span>
                          <strong>{review.project_name}</strong> · {review.recommendation === "inspect_routine"
                            ? `${review.evidence.find((item) => item.kind === "routine_failures")?.count ?? 0} routine failure(s)`
                            : review.recommendation === "review_blocked_work"
                              ? `${review.evidence.find((item) => item.kind === "blocked_tasks")?.count ?? 0} blocked task(s)`
                              : review.recommendation === "inspect_extension_health"
                                ? `${review.evidence.find((item) => item.kind === "connection_failures")?.count ?? 0} external extension connection(s) need attention`
                                : `No activity for ${review.evidence.find((item) => item.kind === "inactivity")?.days ?? 0} days${review.evidence.find((item) => item.kind === "active_extensions") ? ` · ${review.evidence.find((item) => item.kind === "active_extensions")?.count} active extension(s)` : ""}`} · {review.confidence} confidence
                          {review.decision && <small className="lp-bx-inline"> · Reviewed by {review.decision.actor_id}</small>}
                        </span>
                        <span className="lp-bx-row-actions">
                          {canDecideReviews && <>
                            <button type="button" className="lp-bx-btn lp-bx-btn-sm" disabled={savingReviewKey !== null} onClick={() => void decideReview(review, "acknowledge")}>{savingReviewKey === review.review_key ? "Saving…" : "Mark reviewed"}</button>
                            <button type="button" className="lp-bx-btn lp-bx-btn-sm" disabled={savingReviewKey !== null} onClick={() => void decideReview(review, "snooze")}>Snooze 7 days</button>
                            <button type="button" className="lp-bx-btn lp-bx-btn-sm" disabled={savingReviewKey !== null} onClick={() => void decideReview(review, "dismiss")}>Dismiss</button>
                          </>}
                          <button type="button" className="lp-bx-btn lp-bx-btn-sm" onClick={() => router.push(botHref(product.slug, review.project_id))}>Review bot</button>
                        </span>
                        {canDecideReviews && <label className="lp-bx-field lp-bx-full">
                          Review note (optional)
                          <textarea
                            value={reviewNotes[review.review_key] ?? ""}
                            maxLength={240}
                            rows={2}
                            aria-label={`Review note for ${review.project_name}`}
                            placeholder="Record why this bot still needs attention or may be obsolete."
                            onChange={(event) => setReviewNotes((current) => ({ ...current, [review.review_key]: event.target.value }))}
                          />
                        </label>}
                        {review.decision?.note && <p className="lp-bx-muted lp-bx-full">Review note: {review.decision.note}</p>}
                      </div>
                    ))}
                  </section>
                )}

                {projects.length > 0 && <section aria-label="Bot routines and ownership" className="lp-bx-sub">
                  <h3>Routines and ownership</h3>
                  {projects.map((project) => {
                    const latestThread = latestThreadByProject.get(project.id);
                    const projectJobs = scheduledJobs.filter((job) => job.project_id === project.id);
                    const nextRoutine = nextJobFor(project.id);
                    const canTransfer = project.role !== "space" && groupCandidates.some((candidate) => candidate.id === project.id && candidate.owned_by_viewer);
                    return (
                      <div key={project.id} className="lp-bx-line lp-bx-line-wrap">
                        <span className="lp-bx-line-bot">
                          <LiveProjectAvatar project={project} size={24} />
                          <span>
                            <strong>{project.name}</strong>
                            <small>{nextRoutine
                              ? `Next routine: ${nextRoutine.name} · ${relativeTime(new Date(nextRoutine.next_run_at!).toISOString())}`
                              : projectJobs.length > 0
                                ? `${projectJobs.length} routine${projectJobs.length === 1 ? "" : "s"} paused`
                                : "No proactive routine set"}</small>
                          </span>
                        </span>
                        <span className="lp-bx-row-actions">
                          {latestThread && <button type="button" className="lp-bx-btn lp-bx-btn-sm" onClick={() => openThread(project.id, latestThread.id)}>Continue</button>}
                          <button type="button" className="lp-bx-btn lp-bx-btn-sm" disabled={creatingProjectId !== null} onClick={() => latestThread ? openThread(project.id, latestThread.id, "crons") : void startThread(project, "crons")}>Routines</button>
                          <button type="button" className="lp-bx-btn lp-bx-btn-sm" disabled={creatingProjectId !== null} onClick={() => void startThread(project)}>{creatingProjectId === project.id ? "Opening…" : "New chat"}</button>
                        </span>
                        {canTransfer && <span className="lp-bx-row-actions lp-bx-full">
                          <select aria-label={`New owner for ${project.name}`} value={transferRecipientByBot[project.id] ?? ""} onChange={(event) => setTransferRecipientByBot((current) => ({ ...current, [project.id]: event.target.value }))}>
                            <option value="">Choose a Space member</option>
                            {spaceMembers.filter((member) => member.status === "active" && member.end_user_id !== project.created_by).map((member) => <option key={member.end_user_id} value={member.end_user_id}>{member.display_name?.trim() || "Space member"}</option>)}
                          </select>
                          <button type="button" className="lp-bx-btn lp-bx-btn-sm" disabled={ownershipActionId !== null || !transferRecipientByBot[project.id]} onClick={() => void offerBotTransfer(project)}>{ownershipActionId === project.id ? "Sending…" : "Offer ownership"}</button>
                        </span>}
                      </div>
                    );
                  })}
                </section>}

                {canDecideReviews && <section aria-label="Space-admin group membership oversight" className="lp-bx-sub">
                  <h3>Space-admin membership controls</h3>
                  <p className="lp-bx-muted">This view shows membership metadata only. Removing a bot revokes its future access; group conversations stay private to their owners and members.</p>
                  {adminGroupLoadError ? <p role="alert" className="lp-bx-muted">Group membership metadata is unavailable. Refresh the page and try again.</p> : adminGroupMemberships.length === 0 ? <p className="lp-bx-muted">No active or pending guest memberships to manage.</p> : adminGroupMemberships.map((membership) => <div key={`${membership.thread_id}:${membership.bot_id}`} className="lp-bx-line">
                    <span><strong>{membership.bot_name}</strong> in a group hosted by <strong>{membership.host_bot_name}</strong> · {membership.status}{membership.accepted_preset ? ` · ${membership.accepted_preset.replaceAll("_", " ")}` : ""}</span>
                    <button type="button" className="lp-bx-btn lp-bx-btn-sm" disabled={groupActionId !== null} onClick={() => void removeAdminManagedGroupBot(membership)}>
                      {groupActionId === `admin:${membership.thread_id}:${membership.bot_id}` ? "Removing…" : "Remove bot"}
                    </button>
                  </div>)}
                </section>}

                {canDecideReviews && <section aria-label="Legacy bot sharing migration" className="lp-bx-sub">
                  <h3>Legacy sharing migration</h3>
                  {legacySharingLoadError ? <p role="alert" className="lp-bx-muted">Migration status is unavailable. Refresh the page and try again.</p>
                    : !legacySharingPreview ? <output aria-live="polite" className="lp-bx-muted">Loading this Space’s migration status…</output>
                      : legacySharingPreview.legacy_sharing_retired
                        ? <output aria-live="polite" className="lp-bx-muted">Legacy sharing was retired for this Space. Owner chats stay private; {legacySharingPreview.open_quarantine_records} unresolved quarantine record{legacySharingPreview.open_quarantine_records === 1 ? "" : "s"} remain in private admin metadata.</output>
                        : <>
                          <p className="lp-bx-muted">
                            {legacySharingPreview.candidate_projects} shared/public bot{legacySharingPreview.candidate_projects === 1 ? "" : "s"} and {legacySharingPreview.candidate_legacy_group_chats} legacy group chat{legacySharingPreview.candidate_legacy_group_chats === 1 ? "" : "s"} remain. Conversion creates owner-approved, read-only group invitations; ambiguous records are quarantined without exposing identities here.
                          </p>
                          <div className="lp-bx-row-actions">
                            {(legacySharingPreview.candidate_projects > 0 || legacySharingPreview.candidate_legacy_group_chats > 0) && <button type="button" className="lp-bx-btn lp-bx-btn-sm" disabled={legacySharingAction} onClick={() => void runLegacySharingAction("convert")}>
                              {legacySharingAction ? "Working…" : "Convert up to 20 records"}
                            </button>}
                            {legacySharingPreview.candidate_projects === 0 && legacySharingPreview.candidate_legacy_group_chats === 0 && <button type="button" className="lp-bx-btn lp-bx-btn-sm" disabled={legacySharingAction} onClick={() => void runLegacySharingAction("retire")}>
                              {legacySharingAction ? "Retiring…" : "Retire legacy sharing"}
                            </button>}
                          </div>
                          <p className="lp-bx-muted">
                            Ready: {legacySharingPreview.ready_projects} bots, {legacySharingPreview.ready_legacy_group_chats} groups · {legacySharingPreview.open_quarantine_records} unresolved private quarantine record{legacySharingPreview.open_quarantine_records === 1 ? "" : "s"}
                          </p>
                          {legacySharingError && <p role="alert" className="lp-bx-error">{legacySharingError}</p>}
                        </>}
                </section>}
              </details>
            )}
          </>
        )}
      </div>
    </div>
  );
}
