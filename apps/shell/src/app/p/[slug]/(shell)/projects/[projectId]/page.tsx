"use client";
import { KnowledgeSection } from "./KnowledgeSection";
import { resolveOrigamiDropKey } from "@naelao/types";

// Ported from apps/launchpad/src/index.html's Projects page (#projects-view): breadcrumb, a
// header with icon action buttons, a stats row, a searchable thread list with status-colored
// badges, and an agents-in-project grid ending in a "view all" card — using the SAME global
// classes (grid-4, workflow-item, badge-green/amber, search-bar, card-icon, btn-ghost/btn-primary)
// packages/ui/src/styles.css already ports verbatim from that same mockup, so this isn't a
// re-theme, it's actually using the shared system the way the mockup's own markup does.
//
// Kept, not ported: the mockup's per-tile "Credits used" stat (not tracked per-project — would be
// fabricated, same precedent as this codebase's `credits_consumed: null` elsewhere) and each
// thread/agent's fake run counts. Everything else here is real, fetched data.

import { CHAT_KINDS, chatKind, tierForChatKind, type ChatKind } from "@/lib/chat-kinds";
import { AgentPolicyPanel } from "@/components/AgentPolicyPanel";
import { AssistantSidePanelBody } from "@/components/AssistantSidePanels";
import { ManagedRuntimeProfilesPanel } from "@/components/ManagedRuntimeProfilesPanel";
import { ProjectComputersPanel } from "@/components/ProjectComputersPanel";
import { ProjectCoordinationProposalPanel } from "@/components/ProjectCoordinationProposalPanel";
import { ProjectDecisionReviewPanel } from "@/components/ProjectDecisionReviewPanel";
import { useActiveSpace } from "@/lib/active-space-context";
import { useProductAuth } from "@/lib/auth-provider";
import { useProduct } from "@/lib/product-context";
import { relativeTime } from "@/lib/relativeTime";
import { associateProjectDepartment, createDepartment, createThread, getProject, getAgentPolicy, updateAgentPolicy, getAssistantCapabilities, getShellManifest, updateModelConfig, type AgentPolicy, type AssistantCapabilities, getProjectUsageSummary, listAgentDefinitions, listDepartments, listKbDocuments, listProjectDepartments, listProjects, listThreads, deleteBot, setBotPaused, getBotMentionPolicy, setBotMentionPolicy, listLearnings, decideLearning, ApiError, updateProject, setProjectAvatar, type AgentDefinitionSummary, type DepartmentOption, type KbDocument, type Project, type ProjectDepartment, type ProjectUsageSummary, type BotMentionPolicy, type LearningSuggestion, type ThreadSummary } from "@/lib/api";
import { listSharedProjects } from "@/lib/api/shared-projects";
import { SessionPresenceToggle } from "@/components/SessionPresenceToggle";
import { Toast, useToast } from "@naelao/ui";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import * as React from "react";
import { GroupThreadMark } from "@/lib/botAvatar";
import { botChatHref, botHref } from "@/lib/bot-routes";
import { BotTelegramCard } from "@/components/channels/BotTelegramCard";
import { LiveBotAvatar } from "@/components/live/LivePage";
import { OrigamiDropPicker, type OrigamiDropKey } from "@/lib/origamiDrop";
import { LiveIcon } from "@/components/live/icons";
import { RehearsalStepsRow, useRehearsal } from "@/components/live/RehearsalSteps";
import { BotGroupsList } from "@/components/live/BotGroupsList";
import { botColor } from "@/lib/bot-color";
import "@/app/live-pages.css";
import "@/app/live-bots.css";
import "@/app/live-botsettings.css";
import { presentAutonomyPolicy } from "@naelao/agent-sdk";
import { ALLOWED_MODELS, GLM_5_3_FLASH_MODEL, effortOptionsForModel, isValidEffortLevel } from "@naelao/billing-core";

const BOT_SECTIONS = ["about", "instructions", "autonomy", "skills", "channels", "memory", "keys", "chats", "groups", "limits", "advanced"] as const;
type BotSection = (typeof BOT_SECTIONS)[number];

/** Short model names for the Brain and reach select (same allowlist as the Dashboard picker). */
const MODEL_SHORT_LABELS: Record<string, string> = {
  "openrouter/z-ai/glm-5.3-flash": "GLM 5.3 Flash",
  "openrouter/deepseek/deepseek-v4.1-flash-1017": "DeepSeek V4.1 Flash",
  "openrouter/deepseek/deepseek-v4.1-flash-1214": "DeepSeek V4.1 Flash 1214",
  "openrouter/anthropic/claude-haiku-5.5": "Claude Haiku 5.5",
  "openrouter/anthropic/claude-sonnet-5.5": "Claude Sonnet 5.5",
  "openrouter/anthropic/claude-opus-5.5": "Claude Opus 5.5",
};

/** The built-in planner every bot uses unless its owner picks another agent. */
const DEFAULT_PLANNER_ID = "naelao-agent";

const STATUS_BADGE: Record<string, "green" | "amber" | "blue" | undefined> = {
  active: "green",
  archived: undefined,
};

function usagePayerLabel(payer: string): string {
  switch (payer) {
    case "plan_quota": return "Space plan";
    case "platform": return "Platform";
    case "legacy": return "Legacy event";
    default: return "Payer not assigned";
  }
}

/** The shared work this bot has joined, among what the person can see. */
function BotSharedProjects({ spaceId, botId, session, slug }: { spaceId: string; botId: string; slug: string; session: Parameters<typeof listSharedProjects>[1] }) {
  const [titles, setTitles] = React.useState<string[]>([]);
  const { sessionToken, endUserId } = session;
  React.useEffect(() => {
    let stale = false;
    setTitles([]);
    listSharedProjects(spaceId, { sessionToken, endUserId })
      .then((listed) => { if (!stale) setTitles(listed.data.filter((shared) => shared.bot_ids?.includes(botId)).map((shared) => shared.title)); })
      .catch(() => undefined);
    return () => { stale = true; };
  }, [spaceId, botId, sessionToken, endUserId]);
  if (!titles.length) return null;
  return <section className="lp-bx-card" aria-labelledby="bs-shared">
    <h2 id="bs-shared" className="lp-bs-title">Also works in</h2>
    <p>{titles.join(", ")}. <Link href={`/p/${encodeURIComponent(slug)}/shared-projects`}>Manage</Link></p>
  </section>;
}

export default function ProjectDetailPage() {
  const params = useParams<{ slug: string; projectId: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const product = useProduct();
  const { activeSpaceId, activeSpaceName } = useActiveSpace();
  const { session } = useProductAuth();
  const { toast, show } = useToast();
  const [project, setProject] = React.useState<Project | null>(null);
  const [avatarBusy, setAvatarBusy] = React.useState(false);
  const [allProjects, setAllProjects] = React.useState<Project[]>([]);
  const [departments, setDepartments] = React.useState<ProjectDepartment[]>([]);
  const [departmentOptions, setDepartmentOptions] = React.useState<DepartmentOption[]>([]);
  const [departmentLoadError, setDepartmentLoadError] = React.useState(false);
  const [departmentBusy, setDepartmentBusy] = React.useState(false);
  const [departmentToAdd, setDepartmentToAdd] = React.useState("");
  const [newDepartmentName, setNewDepartmentName] = React.useState("");
  const [threads, setThreads] = React.useState<ThreadSummary[]>([]);
  const [usageSummary, setUsageSummary] = React.useState<ProjectUsageSummary | null>(null);
  const [usageLoading, setUsageLoading] = React.useState(true);
  const [usageError, setUsageError] = React.useState(false);
  const [usageDays, setUsageDays] = React.useState(30);
  const [agents, setAgents] = React.useState<AgentDefinitionSummary[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [creating, setCreating] = React.useState(false);
  const [threadQuery, setThreadQuery] = React.useState("");
  const settingsRef = React.useRef<HTMLDivElement>(null);

  const [docs, setDocs] = React.useState<KbDocument[]>([]);
  const [docsLoading, setDocsLoading] = React.useState(true);

  // Editable project policy (execution ceiling,
  // spend cap, max threads, agent bindings) — PATCH succeeds for an admin/owner in the target
  // space; the settings section is still shown to a plain member (read-only save attempt
  // will surface the 403 via toast rather than pre-computing role client-side).
  const [savingSettings, setSavingSettings] = React.useState(false);
  const [savingPause, setSavingPause] = React.useState(false);
  const [draftMaxThreads, setDraftMaxThreads] = React.useState("0");
  const [draftExecutionCeiling, setDraftExecutionCeiling] = React.useState("5");
  const [draftSpendCap, setDraftSpendCap] = React.useState("0");
  const [draftExternalDailyMessageCap, setDraftExternalDailyMessageCap] = React.useState("0");
  const [draftAwayMessage, setDraftAwayMessage] = React.useState("");
  const [draftDefaultAgentId, setDraftDefaultAgentId] = React.useState("");
  const [botMentionPolicy, setBotMentionPolicyDraft] = React.useState<BotMentionPolicy>("group_members");
  const [draftName, setDraftName] = React.useState("");
  const [draftDescription, setDraftDescription] = React.useState("");
  const [learnings, setLearnings] = React.useState<LearningSuggestion[] | null>(null);
  const [learnedFacts, setLearnedFacts] = React.useState<LearningSuggestion[]>([]);
  const [learningsAllowed, setLearningsAllowed] = React.useState(true);
  const [learningBusy, setLearningBusy] = React.useState<string | null>(null);
  const [savingMentionPolicy, setSavingMentionPolicy] = React.useState(false);
  const [mentionPolicyLoadFailed, setMentionPolicyLoadFailed] = React.useState(false);

  const creds = session ? { sessionToken: session.session_token, endUserId: session.end_user_id } : null;
  const rehearsalCreds = React.useMemo(
    () => (session ? { sessionToken: session.session_token, endUserId: session.end_user_id } : null),
    [session],
  );
  const rehearsalTarget = React.useMemo(
    () => (project ? { projectId: project.id, botName: project.name } : null),
    [project],
  );
  // Rehearse (dry run) — the bot's real loop with every action intercepted (Bot settings › Rehearse).
  const rehearsal = useRehearsal(activeSpaceId, rehearsalCreds, rehearsalTarget);

  // ── V1 Bot settings board state ──
  const [section, setSection] = React.useState<BotSection>(() => {
    const requested = searchParams.get("section");
    if (requested && (BOT_SECTIONS as readonly string[]).includes(requested)) return requested as BotSection;
    if (searchParams.get("setup") === "knowledge") return "memory";
    if (searchParams.get("departmentId")) return "advanced";
    return "autonomy";
  });
  React.useEffect(() => {
    if (searchParams.get("setup") === "knowledge") setSection("memory");
    else if (searchParams.get("departmentId")) setSection("advanced");
  }, [searchParams]);
  const [askText, setAskText] = React.useState("");
  const [agentPolicy, setAgentPolicy] = React.useState<AgentPolicy | null>(null);
  const [policyError, setPolicyError] = React.useState<string | null>(null);
  const [savingPolicy, setSavingPolicy] = React.useState(false);
  const [addingAction, setAddingAction] = React.useState(false);
  const [actionDraft, setActionDraft] = React.useState("");
  const [botCaps, setBotCaps] = React.useState<AssistantCapabilities | null>(null);
  const [shellModel, setShellModel] = React.useState<string | null>(null);
  const [shellEffort, setShellEffort] = React.useState<string | null>(null);
  const [savingModel, setSavingModel] = React.useState(false);
  const policyAgentKey = project?.default_agent_id ?? null;

  React.useEffect(() => {
    let current = true;
    setAgentPolicy(null);
    setPolicyError(null);
    if (!creds || !policyAgentKey) return () => { current = false; };
    void getAgentPolicy(activeSpaceId, policyAgentKey, creds)
      .then((policy) => { if (current) setAgentPolicy(policy); })
      .catch(() => { if (current) setPolicyError("Couldn't load how much this bot does alone. Refresh to try again."); });
    return () => { current = false; };
  }, [activeSpaceId, policyAgentKey, session]);

  React.useEffect(() => {
    let current = true;
    if (!creds) return () => { current = false; };
    void getAssistantCapabilities(activeSpaceId, creds, params.projectId)
      .then((caps) => { if (current) setBotCaps(caps); })
      .catch(() => { if (current) setBotCaps({ prebuilts: [], skills: [], prebuilt_count: 0, skill_count: 0 }); });
    void getShellManifest(activeSpaceId, creds)
      .then((manifest) => { if (current) { setShellModel(manifest.model ?? null); setShellEffort(manifest.effort ?? null); } })
      .catch(() => {});
    return () => { current = false; };
  }, [activeSpaceId, params.projectId, session]);

  async function patchPolicy(patch: Partial<AgentPolicy>, failure: string): Promise<boolean> {
    if (!creds || !policyAgentKey) return false;
    setSavingPolicy(true);
    try {
      setAgentPolicy(await updateAgentPolicy(activeSpaceId, policyAgentKey, creds, patch));
      return true;
    } catch (err) {
      show(err instanceof Error ? err.message : failure);
      return false;
    } finally {
      setSavingPolicy(false);
    }
  }

  async function handleAutonomyChoice(choice: "always" | "listed" | "granted") {
    if (!agentPolicy) return;
    if (choice === "always") {
      const listed = agentPolicy.auto_approved_actions ?? [];
      if (listed.length > 0 && !window.confirm(`Always ask means clearing the ${listed.length} pre-approved action${listed.length === 1 ? "" : "s"}. Continue?`)) return;
      await patchPolicy({ approval_mode: "always_ask", auto_approved_actions: [] }, "Couldn't change autonomy (admin role required)");
    } else if (choice === "listed") {
      const ok = await patchPolicy({ approval_mode: "always_ask" }, "Couldn't change autonomy (admin role required)");
      if (ok && (agentPolicy.auto_approved_actions ?? []).length === 0) {
        setAddingAction(true);
        show("Add the actions it may run without asking");
      }
    } else {
      await patchPolicy({ approval_mode: "yolo" }, "Couldn't change autonomy (admin role required)");
    }
  }

  async function handleAddApproved() {
    const action = actionDraft.trim();
    if (!agentPolicy || !action) return;
    const current = agentPolicy.auto_approved_actions ?? [];
    if (current.includes(action)) { setActionDraft(""); return; }
    if (await patchPolicy({ auto_approved_actions: [...current, action] }, "Couldn't update the list (admin role required)")) {
      setActionDraft("");
      setAddingAction(false);
    }
  }

  async function handleRemoveApproved(action: string) {
    if (!agentPolicy) return;
    await patchPolicy({ auto_approved_actions: (agentPolicy.auto_approved_actions ?? []).filter((item) => item !== action) }, "Couldn't update the list (admin role required)");
  }

  async function handleAskBeforeShell(ask: boolean) {
    if (!agentPolicy) return;
    const current = agentPolicy.ask_before_actions ?? [];
    const next = ask ? (current.includes("Bash") ? current : [...current, "Bash"]) : current.filter((item) => item !== "Bash");
    await patchPolicy({ ask_before_actions: next }, "Couldn't update shell approval (admin role required)");
  }

  async function handleModelChange(model: string) {
    if (!creds) return;
    setSavingModel(true);
    try {
      const keepEffort = shellEffort && isValidEffortLevel(model, shellEffort) ? shellEffort : undefined;
      const saved = await updateModelConfig(activeSpaceId, creds, model, keepEffort);
      setShellModel(saved.model);
      setShellEffort(saved.effort ?? keepEffort ?? null);
    } catch (err) {
      show(err instanceof Error ? err.message : "Couldn't change the model (owner or admin only)");
    } finally {
      setSavingModel(false);
    }
  }

  async function handleEffortChange(effort: string) {
    if (!creds) return;
    setSavingModel(true);
    try {
      const saved = await updateModelConfig(activeSpaceId, creds, shellModel ?? GLM_5_3_FLASH_MODEL, effort);
      setShellEffort(saved.effort ?? effort);
    } catch (err) {
      show(err instanceof Error ? err.message : "Couldn't change the effort (owner or admin only)");
    } finally {
      setSavingModel(false);
    }
  }

  /** "Ask <bot> to change itself": opens a new owner chat with the request as its first message. */
  async function handleAskToChange() {
    const text = askText.trim();
    if (!creds || !text || creating) return;
    setCreating(true);
    try {
      const created = await createThread(activeSpaceId, creds, { project_id: params.projectId, title: "Change request", thread_tier: tierForChatKind("owner") });
      setAskText("");
      router.push(botChatHref(product.slug, params.projectId, created.id, { q: text }));
    } catch (err) {
      show(err instanceof Error ? err.message : "Couldn't open a chat");
    } finally {
      setCreating(false);
    }
  }

  React.useEffect(() => {
    let current = true;
    if (!creds || !project || project.created_by !== session?.end_user_id || project.role === "space") return () => { current = false; };
    setMentionPolicyLoadFailed(false);
    void getBotMentionPolicy(activeSpaceId, project.id, creds)
      .then((policy) => { if (current) setBotMentionPolicyDraft(policy); })
      .catch(() => { if (current) setMentionPolicyLoadFailed(true); });
    return () => { current = false; };
  }, [activeSpaceId, project, session]);

  React.useEffect(() => {
    let current = true;
    setUsageSummary(null);
    setUsageError(false);
    if (!creds) {
      setUsageLoading(false);
      return () => { current = false; };
    }
    setUsageLoading(true);
    void getProjectUsageSummary(activeSpaceId, params.projectId, creds, usageDays)
      .then((summary) => { if (current) setUsageSummary(summary); })
      .catch(() => { if (current) setUsageError(true); })
      .finally(() => { if (current) setUsageLoading(false); });
    return () => { current = false; };
  }, [activeSpaceId, params.projectId, session, usageDays]);

  const refresh = React.useCallback(async () => {
    if (!creds) return;
    setLoading(true);
    setProject(null);
    setThreads([]);
    setAgents([]);
    setAllProjects([]);
    setDepartments([]);
    setDepartmentOptions([]);
    try {
      const [p, t, a, allP, projectDepartments, options] = await Promise.all([
        getProject(activeSpaceId, params.projectId, creds),
        // Another person's bot: its chats are theirs, but the bot itself still opens.
        listThreads(activeSpaceId, creds, { projectId: params.projectId, includeSubThreads: true }).catch(() => []),
        listAgentDefinitions(activeSpaceId, creds).catch(() => []),
        listProjects(activeSpaceId, creds).catch(() => []),
        listProjectDepartments(activeSpaceId, params.projectId, creds).catch(() => null),
        listDepartments(activeSpaceId, creds).catch(() => null),
      ]);
      setProject(p);
      setThreads(t);
      setAgents(a);
      setAllProjects(allP);
      setDepartments(projectDepartments ?? []);
      setDepartmentOptions((options ?? []).filter((option) => option.depth === 1 && option.parent_id === activeSpaceId && option.status === "active"));
      setDepartmentLoadError(projectDepartments === null || options === null);
      setDraftMaxThreads(String(p.max_threads ?? 0));
      setDraftExecutionCeiling(String(p.execution_ceiling ?? 5));
      setDraftSpendCap(String(p.daily_spend_cap_credits ?? 0));
      setDraftExternalDailyMessageCap(String(p.external_daily_message_cap ?? 0));
      setDraftAwayMessage(p.away_message ?? "");
      setDraftDefaultAgentId(p.default_agent_id === DEFAULT_PLANNER_ID ? "" : p.default_agent_id ?? "");
      setDraftName(p.name ?? "");
      setDraftDescription(p.description ?? "");
    } catch {
      show("Couldn't load bot");
      setDepartmentLoadError(true);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSpaceId, params.projectId, session]);

  const selectedDepartmentId = searchParams.get("departmentId");
  React.useEffect(() => {
    if (!loading && !departmentLoadError && selectedDepartmentId && !departments.some((department) => department.id === selectedDepartmentId)) {
      setDepartmentLoadError(true);
      const next = new URLSearchParams(searchParams.toString());
      next.delete("departmentId");
      router.replace(`?${next.toString()}`);
    }
  }, [departments, departmentLoadError, selectedDepartmentId, searchParams, router, loading]);

  async function attachDepartment(departmentId: string) {
    if (!creds || !departmentId || departmentBusy) return;
    setDepartmentBusy(true);
    try {
      await associateProjectDepartment(activeSpaceId, params.projectId, departmentId, creds);
      await refresh();
      const next = new URLSearchParams(searchParams.toString());
      next.set("departmentId", departmentId);
      router.push(`?${next.toString()}`);
    } catch (error) {
      show(error instanceof Error ? error.message : "Couldn't link subspace");
    } finally {
      setDepartmentBusy(false);
    }
  }

  async function createAndAttachDepartment() {
    if (!creds || !newDepartmentName.trim() || departmentBusy) return;
    setDepartmentBusy(true);
    try {
      const department = await createDepartment(activeSpaceId, newDepartmentName.trim(), creds);
      await associateProjectDepartment(activeSpaceId, params.projectId, department.id, creds);
      setNewDepartmentName("");
      await refresh();
      const next = new URLSearchParams(searchParams.toString()); next.set("departmentId", department.id);
      router.push(`?${next.toString()}`);
    } catch (error) {
      show(error instanceof Error ? error.message : "Couldn't create subspace");
      await refresh();
    } finally {
      setDepartmentBusy(false);
    }
  }

  const refreshDocs = React.useCallback(async (showLoading = true) => {
    if (!creds) return;
    if (showLoading) setDocsLoading(true);
    try {
      setDocs(await listKbDocuments(activeSpaceId, creds, params.projectId));
    } catch {
      show("Couldn't load knowledge base");
    } finally {
      if (showLoading) setDocsLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSpaceId, params.projectId, session]);

  React.useEffect(() => {
    void refresh();
    void refreshDocs();
  }, [refresh, refreshDocs]);

  React.useEffect(() => {
    if (!docs.some((document) => document.status === "deleting")) return;
    const timer = setInterval(() => { void refreshDocs(false); }, 5_000);
    return () => clearInterval(timer);
  }, [docs, refreshDocs]);

  // Defensive re-fetch on regaining focus: a thread created from this project's own "New Thread"
  // button navigates straight into it, so coming back here (tab switch, browser back) should
  // never show a stale list from before that thread existed.
  React.useEffect(() => {
    function onFocus() {
      void refresh();
    }
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);

  async function handleNewThread(kind: ChatKind = "owner") {
    if (!creds) return;
    setCreating(true);
    try {
      const title = kind === "owner" ? "New owner chat" : kind === "customer" ? "New customer chat" : "New group chat";
      const created = await createThread(activeSpaceId, creds, { project_id: params.projectId, title, thread_tier: tierForChatKind(kind) });
      // Open it. Creating a thread and being left staring at the same list is a dead end — the
      // point of making one is to start working in it.
      router.push(botChatHref(product.slug, params.projectId, created.id));
    } catch (err) {
      show(err instanceof Error ? err.message : "Failed to create thread");
    } finally {
      setCreating(false);
    }
  }

  async function handleSaveSettings() {
    if (!creds) return;
    setSavingSettings(true);
    try {
      const updated = await updateProject(activeSpaceId, params.projectId, creds, {
        max_threads: Number(draftMaxThreads) || 0,
        execution_ceiling: Number(draftExecutionCeiling) || 1,
        daily_spend_cap_credits: Number(draftSpendCap) || 0,
        external_daily_message_cap: Number(draftExternalDailyMessageCap) || 0,
        away_message: draftAwayMessage.trim() || null,
        // "Project Bot default" keeps the bot bound to the default planner; a null binding would
        // drop it from the Bots page and from group chats.
        default_agent_id: draftDefaultAgentId || (project?.default_agent_id ? DEFAULT_PLANNER_ID : null),
        ...(draftName.trim() && draftName.trim() !== project?.name ? { name: draftName.trim() } : {}),
        ...(draftDescription.trim() !== (project?.description ?? "").trim() ? { description: draftDescription.trim() } : {}),
      });
      setProject(updated);
      show("Settings saved");
    } catch (err) {
      show(err instanceof Error ? err.message : "Failed to save settings (admin role required)");
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleAvatarChange(key: OrigamiDropKey) {
    if (!creds || !project || avatarBusy) return;
    setAvatarBusy(true);
    try {
      const saved = await setProjectAvatar(activeSpaceId, params.projectId, key, creds);
      setProject(current => current ? { ...current, avatar_key: saved.avatar_key } : current);
      show("Bot avatar saved");
    } catch (error) {
      show(error instanceof Error ? error.message : "Couldn't save Bot avatar");
    } finally { setAvatarBusy(false); }
  }

  // Live plan "Memory" card: team learnings for this bot (managers see pending ones to decide).
  const learningsToken = creds?.sessionToken;
  React.useEffect(() => {
    let current = true;
    if (!creds) return () => { current = false; };
    setLearnings(null);
    listLearnings(activeSpaceId, params.projectId, creds)
      .then((rows) => { if (current) { setLearnings(rows); setLearningsAllowed(true); } })
      .catch((err) => { if (current) { setLearnings([]); if (err instanceof ApiError && err.status === 403) setLearningsAllowed(false); } });
    listLearnings(activeSpaceId, params.projectId, creds, "decided")
      .then((rows) => { if (current) setLearnedFacts(rows.filter((row) => row.status === "approved")); })
      .catch(() => { if (current) setLearnedFacts([]); });
    return () => { current = false; };
  }, [activeSpaceId, params.projectId, learningsToken]);

  async function handleDecideLearning(row: LearningSuggestion, decision: "approve" | "reject") {
    if (!creds || learningBusy) return;
    setLearningBusy(row.id);
    try {
      await decideLearning(activeSpaceId, params.projectId, row.id, decision, creds);
      setLearnings((prev) => (prev ?? []).filter((item) => item.id !== row.id));
      if (decision === "approve") setLearnedFacts((prev) => [{ ...row, status: "approved" }, ...prev]);
    } catch {
      show("That learning was already reviewed or couldn't be saved.");
    } finally {
      setLearningBusy(null);
    }
  }

  async function handleSaveMentionPolicy(next?: BotMentionPolicy) {
    if (!creds || !project || savingMentionPolicy) return;
    const policy = next ?? botMentionPolicy;
    if (next) setBotMentionPolicyDraft(next);
    setSavingMentionPolicy(true);
    try {
      const saved = await setBotMentionPolicy(activeSpaceId, project.id, policy, creds);
      setBotMentionPolicyDraft(saved);
      setMentionPolicyLoadFailed(false);
      show("Mention policy saved");
    } catch (err) {
      show(err instanceof Error ? err.message : "Couldn't save mention policy");
    } finally {
      setSavingMentionPolicy(false);
    }
  }

  const [savingPresence, setSavingPresence] = React.useState(false);
  async function handleSessionPresence(next: boolean) {
    if (!creds || !project || savingPresence) return;
    setSavingPresence(true);
    try {
      await updateProject(activeSpaceId, params.projectId, creds, { allow_session_presence: next });
      setProject(current => current ? { ...current, allow_session_presence: next } : current);
      show(next ? "Members can now see when a private chat is working" : "Private chats are hidden from other members");
    } catch (err) {
      show(err instanceof Error ? err.message : "Couldn't save that setting");
    } finally {
      setSavingPresence(false);
    }
  }

  async function handleBotPauseToggle() {
    if (!creds || !project || savingPause) return;
    const paused = !project.bot_paused;
    if (paused && !window.confirm(`Pause ${project.name}? New chats, scheduled runs and automatic customer replies will wait until you resume this bot. Work already in progress may finish.`)) return;
    setSavingPause(true);
    try {
      const result = await setBotPaused(activeSpaceId, params.projectId, paused, creds);
      setProject(current => current ? { ...current, bot_paused: result.bot_paused ? 1 : 0,
        bot_paused_at: result.bot_paused_at, bot_paused_by: result.bot_paused_by } : current);
      show(paused ? "Bot paused" : "Bot resumed");
    } catch (err) {
      show(err instanceof Error ? err.message : "Couldn't update bot status");
    } finally {
      setSavingPause(false);
    }
  }

  async function handleDeleteBot() {
    if (!creds || !project || savingPause) return;
    const typed = window.prompt(`Delete ${project.name}? You can restore it for 30 days; after that its files are erased. Type the bot's name to delete it.`);
    if (typed === null) return;
    if (typed.trim() !== project.name.trim()) { show("The name didn't match, so nothing was deleted"); return; }
    setSavingPause(true);
    try {
      await deleteBot(activeSpaceId, params.projectId, typed.trim(), creds);
      show(`${project.name} deleted. Restore it from the Bots page within 30 days.`);
      router.push(`/p/${params.slug}/bots`);
    } catch (err) {
      show(err instanceof Error ? err.message : "Couldn't delete the bot");
    } finally {
      setSavingPause(false);
    }
  }

  if (loading) return <div className="page-view lp-page lp-bs lp-bs-loading" role="status">Loading…</div>;
  if (!project) return <div className="page-view lp-page lp-bs lp-bs-loading">Bot not found.</div>;

  const lastActivityAt = threads.length > 0
    ? threads.reduce((latest, t) => (t.updated_at > latest ? t.updated_at : latest), threads[0]!.updated_at)
    : null;
  const latestThread = threads.length > 0 ? threads.reduce((latest, t) => (t.updated_at > latest.updated_at ? t : latest), threads[0]!) : null;
  const visibleThreads = threadQuery.trim()
    ? threads.filter((t) => (t.title ?? "Untitled thread").toLowerCase().includes(threadQuery.trim().toLowerCase()))
    : threads;

  // ── Live plan Bot settings board (LPBot / MBot) ──────────────────────────────────────────────
  const color = botColor(project.id);
  const isOwner = !!session && project.created_by === session.end_user_id;
  const canSetMention = !!creds && isOwner && project.role !== "space";
  const ownerText = project.role === "space" ? "Space bot" : isOwner ? "owned by you" : "shared with you";
  const plannerName = agents.find((a) => a.id === project.default_agent_id)?.name ?? "Bot default";
  const spendCap = project.daily_spend_cap_credits ?? 0;
  const messageCap = project.external_daily_message_cap ?? 0;
  const ceiling = project.execution_ceiling ?? 5;
  const workerAgents = project.allowed_agent_ids ? agents.filter((a) => project.allowed_agent_ids!.includes(a.id)) : [];
  const capabilities: Array<{ label: string; value: string; tone: "good" | "warn" | "muted" }> = [
    { label: "Start new chats and routines", value: project.bot_paused ? "Paused" : "Can do", tone: project.bot_paused ? "muted" : "good" },
    { label: "Run scripts and tools", value: `Up to tier ${ceiling} of 6`, tone: ceiling >= 5 ? "good" : "warn" },
    { label: "Spend credits", value: spendCap > 0 ? `Up to ${spendCap.toLocaleString()} a day` : "No daily cap", tone: spendCap > 0 ? "warn" : "good" },
    { label: "Message people outside the space", value: messageCap > 0 ? `Up to ${messageCap.toLocaleString()} a day each` : "No daily limit", tone: messageCap > 0 ? "warn" : "good" },
    ...workerAgents.slice(0, 4).map((agent) => ({ label: `Hand work to ${agent.name ?? "a worker"}`, value: "Can do", tone: "good" as const })),
  ];
  const avgDaily = usageSummary && usageSummary.days > 0 ? usageSummary.cost_credits / usageSummary.days : null;
  const capShare = spendCap > 0 && avgDaily !== null ? Math.min(1, avgDaily / spendCap) : null;
  const MENTION_OPTIONS: Array<{ key: BotMentionPolicy; label: string }> = [
    { key: "anyone", label: "Anyone in the group" },
    { key: "group_members", label: "Group members I approve" },
    { key: "nobody", label: "Nobody" },
  ];
  const openChat = () => {
    if (latestThread && chatKind(latestThread) === "owner") router.push(botChatHref(product.slug, project.id, latestThread.id));
    else void handleNewThread("owner");
  };

  // ── V1 Bot settings board: header with ask/pause, a profile card with section nav and stats on
  // the left, the selected section on the right (Autonomy is the board's default view). ──
  const policyAgentId = project.default_agent_id;
  const policyShared = policyAgentId ? allProjects.filter((p) => p.id !== project.id && p.default_agent_id === policyAgentId).length : 0;
  const autonomyChoice: "always" | "listed" | "granted" | null = !agentPolicy ? null
    : agentPolicy.approval_mode === "yolo" ? "granted"
      : (agentPolicy.auto_approved_actions?.length ?? 0) > 0 ? "listed" : "always";
  const askBefore = agentPolicy?.ask_before_actions ?? [];
  const autoApproved = agentPolicy?.auto_approved_actions ?? [];
  const weekAgo = Date.now() - 7 * 86_400_000;
  const chatsThisWeek = threads.filter((t) => new Date(t.updated_at).getTime() >= weekAgo).length;
  const recentlyActive = lastActivityAt ? Date.now() - new Date(lastActivityAt).getTime() < 15 * 60_000 : false;
  const statusLabel = project.bot_paused ? "Paused" : recentlyActive ? "Working" : lastActivityAt ? `Idle · active ${relativeTime(lastActivityAt)}` : "Idle";
  const statusTone = project.bot_paused ? "muted" : recentlyActive ? "good" : "idle";
  const since = new Date(project.created_at);
  const sinceLabel = Number.isNaN(since.getTime()) ? null : since.toLocaleDateString(undefined, since.getFullYear() === new Date().getFullYear() ? { month: "long" } : { month: "long", year: "numeric" });
  const roleLabel = project.role === "space" ? "Space bot" : (project.description?.trim() || ownerText);
  const modelId = shellModel ?? GLM_5_3_FLASH_MODEL;
  const effortOptions = effortOptionsForModel(modelId);
  const NAV: Array<{ key: BotSection; label: string; group?: "more" }> = [
    { key: "about", label: "About" },
    { key: "instructions", label: "Instructions" },
    { key: "autonomy", label: "Autonomy" },
    { key: "skills", label: botCaps ? `Skills · ${botCaps.skill_count}` : "Skills" },
    { key: "channels", label: "Channels" },
    { key: "memory", label: `Memory · ${learnedFacts.length}` },
    { key: "keys", label: "Own AI keys" },
    { key: "chats", label: `Chats · ${threads.length}`, group: "more" },
    { key: "groups", label: "Groups", group: "more" },
    { key: "limits", label: "Limits and usage", group: "more" },
    { key: "advanced", label: "Advanced", group: "more" },
  ];
  const AUTONOMY_CARDS: Array<{ key: "always" | "listed" | "granted"; title: string; body: string }> = [
    { key: "always", title: "Always ask", body: `${project.name} proposes, you press go on every step.` },
    { key: "listed", title: "Ask for anything not pre-approved", body: "Runs approved actions, asks for the rest." },
    { key: "granted", title: "Run within granted access", body: "Works alone inside its apps and limits. Asks only past a limit." },
  ];

  return (
    <div
      className="page-view lp-page lp-bot-page lsb"
      style={{ ["--lp-bot" as string]: color.hex, ["--lp-bot-rgb" as string]: color.rgb }}
    >
      <div className="lsb-inner">
        <header className="lsb-head">
          <div className="lsb-titles">
            <span className="lsb-crumb"><Link href={`/p/${product.slug}/bots`}>Bots</Link> › {project.name}</span>
            <h1>{project.name}’s settings</h1>
          </div>
          <form className="lsb-ask" onSubmit={(event) => { event.preventDefault(); void handleAskToChange(); }}>
            <svg aria-hidden="true" viewBox="0 0 16 16" width={14} height={14} fill="none" stroke="currentColor" strokeWidth={1.4}><path d="M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3M3.4 3.4l2.1 2.1M10.5 10.5l2.1 2.1M3.4 12.6l2.1-2.1M10.5 5.5l2.1-2.1" /></svg>
            <input aria-label={`Ask ${project.name} to change itself`} placeholder={`Ask ${project.name} to change itself…`} value={askText} onChange={(event) => setAskText(event.target.value)} maxLength={2000} />
            <button type="submit" aria-label="Send" disabled={!askText.trim() || creating}>↑</button>
          </form>
          {project.viewer_can_pause && (
            <button type="button" className="lsb-btn" onClick={() => void handleBotPauseToggle()} disabled={savingPause}>
              {project.bot_paused
                ? <><svg aria-hidden="true" viewBox="0 0 16 16" width={12} height={12} fill="currentColor"><path d="M4 2.5l9 5.5-9 5.5z" /></svg>{savingPause ? "Saving…" : `Resume ${project.name}`}</>
                : <><svg aria-hidden="true" viewBox="0 0 16 16" width={12} height={12} fill="currentColor"><rect x="3.5" y="2.5" width="3" height="11" rx="1" /><rect x="9.5" y="2.5" width="3" height="11" rx="1" /></svg>{savingPause ? "Saving…" : `Pause ${project.name}`}</>}
            </button>
          )}
          {project.viewer_can_pause && (
            <button type="button" className="lsb-btn" onClick={() => void handleDeleteBot()} disabled={savingPause}>Delete</button>
          )}
        </header>

        {Boolean(project.bot_paused) && <div role="status" className="lp-bs-paused">
          <strong>This bot is paused.</strong> New chats and automatic customer replies are held until an owner or Space admin resumes it. Work already in progress may finish.
        </div>}

        <div className="lsb-grid">
          <aside className="lsb-card lsb-side" aria-label={`${project.name} profile`}>
            <div className="lsb-profile">
              <LiveBotAvatar id={project.id} name={project.name} avatarKey={project.role === "space" ? project.avatar_key : resolveOrigamiDropKey(project.id, project.avatar_key)} size={72} />
              <strong className="lsb-name">{project.name}</strong>
              <span className="lsb-role">{roleLabel}{sinceLabel ? ` · since ${sinceLabel}` : ""}</span>
              <span className={`lsb-status lsb-status-${statusTone}`}><span aria-hidden="true" />{statusLabel}</span>
            </div>
            <div style={{ padding: 16, borderTop: "1px solid var(--border, #e5e7eb)" }}>
              <OrigamiDropPicker value={project.role === "space" ? project.avatar_key : resolveOrigamiDropKey(project.id, project.avatar_key)} onChange={(key) => void handleAvatarChange(key)} disabled={avatarBusy || !project.viewer_can_change_avatar} />
              <output aria-live="polite" style={{ display: "block", margin: "8px 0 0", fontSize: 12, color: "var(--muted, #666)" }}>
                {avatarBusy ? "Saving Bot avatar…" : project.viewer_can_change_avatar ? "Choose an avatar for this Bot. Your choice is saved automatically." : "Only this Bot’s owner or a Space admin can change its avatar."}
              </output>
            </div>
            <nav className="lsb-nav" aria-label="Bot settings sections">
              {NAV.map((item, index) => (
                <React.Fragment key={item.key}>
                  {item.group === "more" && NAV[index - 1]?.group !== "more" && <span className="lsb-nav-sep" aria-hidden="true" />}
                  <button type="button" aria-current={section === item.key ? "page" : undefined} className={section === item.key ? "is-active" : undefined} onClick={() => setSection(item.key)}>
                    {item.label}
                  </button>
                </React.Fragment>
              ))}
            </nav>
            <div className="lsb-stats">
              <div><strong>{chatsThisWeek}</strong><span>chats this week</span></div>
              <div><strong>{threads.length}</strong><span>chats in all</span></div>
              <div><strong>{docs.length}</strong><span>knowledge docs</span></div>
              <div><strong>{usageLoading ? "…" : usageSummary ? usageSummary.cost_credits.toLocaleString() : "—"}</strong><span>credits · {usageDays} days</span></div>
            </div>
            <button type="button" className="lsb-open" onClick={openChat} disabled={creating}>
              {creating ? "Opening…" : `Open chat with ${project.name}`}
            </button>
          </aside>

          <div className="lsb-main">
            {section === "autonomy" && <>
              <section className="lsb-card" aria-labelledby="lsb-alone">
                <div className="lsb-card-head">
                  <h2 id="lsb-alone">How much {project.name} does alone</h2>
                  {agentPolicy && <span className="lsb-pill">{presentAutonomyPolicy(agentPolicy).label}</span>}
                </div>
                {!policyAgentId ? <p className="lsb-muted">This bot has no planner yet, so it always asks. Pick one under About.</p>
                  : policyError ? <p className="lsb-muted" role="alert">{policyError}</p>
                  : !agentPolicy ? <p className="lsb-muted" role="status">Loading…</p> : <>
                    <div className="lsb-radios" role="radiogroup" aria-label={`How much ${project.name} does alone`}>
                      {AUTONOMY_CARDS.map((card) => (
                        <button key={card.key} type="button" role="radio" aria-checked={autonomyChoice === card.key} className={autonomyChoice === card.key ? "is-on" : undefined} disabled={savingPolicy} onClick={() => void handleAutonomyChoice(card.key)}>
                          <span className="lsb-radio-dot" aria-hidden="true" />
                          <span className="lsb-radio-text"><strong>{card.title}</strong><span>{card.body}</span></span>
                        </button>
                      ))}
                    </div>
                    {policyShared > 0 && <p className="lsb-note">This planner is shared: the setting also applies to {policyShared} other bot{policyShared === 1 ? "" : "s"} that use it.</p>}
                  </>}
              </section>

              <div className="lsb-row">
                <section className="lsb-card lsb-grow" aria-labelledby="lsb-never">
                  <div className="lsb-card-head">
                    <h2 id="lsb-never">Never needs to ask about</h2>
                    {agentPolicy && <button type="button" className="lsb-btn lsb-btn-sm" onClick={() => setAddingAction((value) => !value)} disabled={savingPolicy}>
                      <LiveIcon name="plus" size={12} /> Add
                    </button>}
                  </div>
                  {agentPolicy ? <>
                    {addingAction && <form className="lsb-add" onSubmit={(event) => { event.preventDefault(); void handleAddApproved(); }}>
                      <input aria-label="Action it may run without asking" list="lsb-action-options" placeholder="Action name, e.g. send_email" value={actionDraft} onChange={(event) => setActionDraft(event.target.value)} autoFocus />
                      <datalist id="lsb-action-options">
                        {(botCaps?.prebuilts ?? []).filter((item) => !autoApproved.includes(item.name)).map((item) => <option key={item.name} value={item.name}>{item.description}</option>)}
                      </datalist>
                      <button type="submit" className="lsb-btn lsb-btn-sm lsb-btn-dark" disabled={!actionDraft.trim() || savingPolicy}>Add</button>
                    </form>}
                    {autoApproved.length === 0 ? <p className="lsb-muted">Nothing yet. {project.name} asks before every action.</p> : (
                      <div className="lsb-chips">
                        {autoApproved.map((action) => (
                          <span key={action} className="lsb-chip">{action}
                            <button type="button" aria-label={`Remove ${action}`} disabled={savingPolicy} onClick={() => void handleRemoveApproved(action)}>×</button>
                          </span>
                        ))}
                      </div>
                    )}
                    <p className="lsb-foot">{askBefore.length > 0 ? `Always asks: ${askBefore.map((a) => a === "Bash" ? "shell commands" : a).join(", ")}.` : "Spending past its limits always needs you."}</p>
                  </> : <p className="lsb-muted">{policyAgentId ? "Loading…" : "Available once a planner is set."}</p>}
                </section>

                <section className="lsb-card lsb-limits" aria-labelledby="lsb-limits">
                  <div className="lsb-card-head">
                    <h2 id="lsb-limits">Limits</h2>
                    <button type="button" className="lsb-link" onClick={() => setSection("limits")}>Change</button>
                  </div>
                  <div className="lsb-limit">
                    <span>Credits per day</span>
                    <strong>{spendCap > 0 ? (avgDaily !== null ? `${Math.round(avgDaily).toLocaleString()} of ${spendCap.toLocaleString()}` : `up to ${spendCap.toLocaleString()}`) : "No cap"}</strong>
                    <span className="lsb-bar" aria-hidden="true"><span style={{ width: `${capShare !== null ? Math.max(2, capShare * 100) : spendCap > 0 ? 2 : 0}%` }} /></span>
                  </div>
                  <div className="lsb-limit">
                    <span>Messages outside, per person a day</span>
                    <strong>{messageCap > 0 ? `up to ${messageCap.toLocaleString()}` : "No limit"}</strong>
                    <span className="lsb-bar" aria-hidden="true"><span style={{ width: messageCap > 0 ? "100%" : "0%" }} /></span>
                  </div>
                  <div className="lsb-limit">
                    <span>Scripts and tools</span>
                    <strong>tier {ceiling} of 6</strong>
                    <span className="lsb-bar" aria-hidden="true"><span style={{ width: `${(ceiling / 6) * 100}%` }} /></span>
                  </div>
                  {agentPolicy && (
                    <label className="lsb-switch-row">
                      <input type="checkbox" checked={askBefore.includes("Bash")} disabled={savingPolicy} onChange={(event) => void handleAskBeforeShell(event.target.checked)} />
                      <span className="lsb-switch" aria-hidden="true" />
                      Ask before running shell commands
                    </label>
                  )}
                </section>
              </div>

              <section className="lsb-card" aria-labelledby="lsb-brain">
                <h2 id="lsb-brain">Brain and reach</h2>
                <div className="lsb-brain">
                  <div>
                    <span className="lsb-label">Model</span>
                    <select className="lsb-select" aria-label="Model" value={modelId} disabled={savingModel} onChange={(event) => void handleModelChange(event.target.value)}>
                      {(ALLOWED_MODELS as readonly string[]).map((id) => <option key={id} value={id}>{MODEL_SHORT_LABELS[id] ?? id}</option>)}
                    </select>
                  </div>
                  <div>
                    <span className="lsb-label">Effort</span>
                    <div className="lsb-seg" role="radiogroup" aria-label="Effort">
                      {effortOptions.map((option) => (
                        <button key={option.level} type="button" role="radio" aria-checked={(shellEffort ?? "low") === option.level} disabled={savingModel} onClick={() => void handleEffortChange(option.level)}>
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <span className="lsb-label">Reachable on</span>
                    <div className="lsb-reach">
                      <span className="lsb-reach-on">✓ Chat</span>
                      <button type="button" className="lsb-reach-add" onClick={() => setSection("channels")}>+ Channels</button>
                    </div>
                  </div>
                </div>
                <p className="lsb-foot">Model and effort are set for the whole Space, so every bot here uses them.</p>
              </section>

              <section className="lsb-card" aria-labelledby="lsb-rehearse">
                <div className="lsb-card-head">
                  <h2 id="lsb-rehearse">Rehearse</h2>
                  <span className="lsb-pill">Dry run · nothing is sent</span>
                </div>
                <form className="lsb-rehearse" onSubmit={(event) => { event.preventDefault(); void rehearsal.run(); }}>
                  <input aria-label="Dry-run request" placeholder={`“A request you’d give ${project.name}”`} maxLength={2000}
                    value={rehearsal.prompt} onChange={(event) => rehearsal.setPrompt(event.target.value)} disabled={rehearsal.running} />
                  <button type="submit" className="lsb-btn" disabled={rehearsal.running || !rehearsal.prompt.trim() || !creds}>
                    <svg aria-hidden="true" viewBox="0 0 16 16" width={12} height={12} fill="currentColor"><path d="M4 2.5l9 5.5-9 5.5z" /></svg>
                    {rehearsal.running ? "Rehearsing…" : rehearsal.result && rehearsal.ranPrompt === rehearsal.prompt.trim() ? "Run again" : "Run"}
                  </button>
                </form>
                {rehearsal.error ? <p className="lrh-error" role="alert">{rehearsal.error}</p> : null}
                {rehearsal.result ? <RehearsalStepsRow result={rehearsal.result} /> : null}
                <p className="lsb-foot">
                  {project.name} plans with its real model, settings and approvals, but every action is stopped before it runs. Nothing is sent or saved; the model use is billed like a normal run.
                </p>
              </section>
            </>}

            {section === "about" && <div className="lsb-stack">
              <section className="lp-bx-card" aria-labelledby="bs-job" ref={settingsRef}>
                <h2 id="bs-job" className="lp-bs-title">About</h2>
                <div className="lp-bs-two">
                  <label className="lp-bx-field">
                    Name
                    <input value={draftName} maxLength={120} onChange={(event) => setDraftName(event.target.value)} />
                  </label>
                  <label className="lp-bx-field">
                    Planner
                    <select aria-label="Bot planner" value={draftDefaultAgentId} onChange={(e) => setDraftDefaultAgentId(e.target.value)}>
                      <option value="">Bot default</option>
                      {agents.map((a) => <option key={a.id} value={a.id}>{a.name ?? a.id}</option>)}
                    </select>
                  </label>
                </div>
                <div className="lp-bs-save">
                  <span className="lp-bx-muted">Planner now: {plannerName}</span>
                  <button type="button" className="lp-bx-btn lp-bx-btn-dark lp-bx-btn-sm" onClick={() => void handleSaveSettings()} disabled={savingSettings}>
                    {savingSettings ? "Saving…" : "Save settings"}
                  </button>
                </div>
              </section>
              <section className="lp-bx-card" aria-labelledby="bs-cando">
                <h2 id="bs-cando" className="lp-bs-title">What {project.name} can do</h2>
                {capabilities.map((item) => (
                  <div key={item.label} className="lp-bs-cap">
                    <span>{item.label}</span>
                    <span className={`lp-bs-pill lp-bs-pill-${item.tone}`}>{item.value}</span>
                  </div>
                ))}
                <p className="lp-bx-muted lp-bs-gap">Limits are set under Budget and schedule and in More for this bot.</p>
              </section>
            </div>}

            {section === "instructions" && <div className="lsb-stack">
              <section className="lp-bx-card" aria-labelledby="bs-instructions">
                <h2 id="bs-instructions" className="lp-bs-title">Instructions</h2>
                <label className="lp-bx-field lp-bs-gap">
                  Instructions
                  <textarea rows={4} value={draftDescription} maxLength={2000} placeholder="Describe this bot's job in a sentence or two." onChange={(event) => setDraftDescription(event.target.value)} />
                </label>
                <div className="lp-bs-save">
                  <span className="lp-bx-muted">What {project.name} reads before every chat.</span>
                  <button type="button" className="lp-bx-btn lp-bx-btn-dark lp-bx-btn-sm" onClick={() => void handleSaveSettings()} disabled={savingSettings}>
                    {savingSettings ? "Saving…" : "Save instructions"}
                  </button>
                </div>
              </section>
            </div>}

            {section === "skills" && <div className="lsb-stack">
              <section className="lp-bx-card" aria-labelledby="bs-skills">
                <h2 id="bs-skills" className="lp-bs-title">Skills</h2>
                {!botCaps ? <p className="lp-bx-muted" role="status">Loading…</p> : <>
                  {botCaps.skills.length === 0 ? <p className="lp-bx-muted">No learned skills yet. {project.name} learns them as it repeats work you approve.</p> : (
                    <div className="lsb-chips">
                      {botCaps.skills.map((skill, index) => <span key={`${skill.name}:${index}`} className="lsb-chip lsb-chip-plain">{skill.name}</span>)}
                    </div>
                  )}
                  <p className="lp-bx-muted lp-bs-gap">Built-in tools · {botCaps.prebuilt_count}</p>
                  <div className="lsb-chips">
                    {botCaps.prebuilts.map((item) => <span key={item.name} className="lsb-chip lsb-chip-plain" title={item.description}>{item.name}</span>)}
                  </div>
                </>}
              </section>
              <section className="lp-bx-sub lp-bs-legacy" aria-label="Workers">

      <div className="section-label">Workers in this bot</div>
      {agents.length === 0 ? (
        <p style={{ color: "var(--text3)", fontSize: 13, marginBottom: 24 }}>
          No workers installed in this space yet — your assistant can set one up when you ask.
        </p>
      ) : (
        <div className="grid-3">
          {agents.map((a) => (
            <div key={a.id} className="card agent-card">
              <div className="card-icon">
                <svg viewBox="0 0 16 16" fill="none" strokeWidth={1.5} stroke="var(--accent)"><rect x="3" y="3" width="10" height="10" rx="2" /><circle cx="6" cy="7" r="1" /><circle cx="10" cy="7" r="1" /><path d="M6 10C6 10 7 11 10 10" /></svg>
              </div>
              <div className="card-title">{a.name ?? a.id}</div>
              {a.description && <div className="card-desc">{a.description}</div>}
              {a.id === project.default_agent_id && (
                <div style={{ marginTop: 8 }}>
                  <span className="badge badge-green"><span className="badge-dot" />Bot planner</span>
                </div>
              )}
              {creds && (
                <div style={{ marginTop: 8, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                  <AgentPolicyPanel spaceId={activeSpaceId} agentId={a.id} session={creds} canEdit />
                  <Link
                    href={`/p/${product.slug}/agents/${encodeURIComponent(a.id)}`}
                    style={{ fontSize: 11.5, color: "var(--accent)", textDecoration: "none" }}
                  >
                    All settings →
                  </Link>
                </div>
              )}
            </div>
          ))}
          <Link href={`/p/${product.slug}/discover?tab=workers`} className="card" style={{ borderStyle: "dashed", display: "flex", alignItems: "center", justifyContent: "center", flexDirection: "column", gap: 6, minHeight: 90, textDecoration: "none" }}>
            <svg viewBox="0 0 16 16" fill="none" strokeWidth={1.5} stroke="var(--text3)" width={16} height={16}><circle cx="8" cy="8" r="6" /></svg>
            <div style={{ fontSize: 12, color: "var(--text3)" }}>Create or manage workers</div>
          </Link>
        </div>
      )}

              </section>
            </div>}

            {section === "channels" && <div className="lsb-stack">
              <section className="lp-bx-sub lp-bs-legacy" aria-label="Extensions, runtimes and channels">
      {session && <section className="settings-block" style={{ marginTop: 24, padding: 16 }}>
        <div className="section-label" style={{ marginTop: 0 }}>Bot extensions and channels</div>
        <p style={{ color: "var(--text3)", fontSize: 13, margin: "0 0 12px" }}>
          External conversations run through installed, project-scoped extensions. They do not open or act as internal Project Bot threads.
        </p>
        <AssistantSidePanelBody
          tab="channels"
          spaceId={activeSpaceId}
          projectId={project.id}
          session={creds!}
          isChildSpace={activeSpaceId !== product.space_id}
        />
      </section>}

      {creds && <BotTelegramCard spaceId={activeSpaceId} projectId={project.id} session={creds} />}
      {creds && <ManagedRuntimeProfilesPanel spaceId={activeSpaceId} projectId={project.id} session={creds} />}
      {creds && <ProjectComputersPanel spaceId={activeSpaceId} projectId={project.id} session={creds} />}
              </section>
            </div>}

            {section === "memory" && <div className="lsb-stack">
              <section className="lp-bx-card" aria-labelledby="bs-memory" data-testid="learnings-review">
                <h2 id="bs-memory" className="lp-bs-title">Memory</h2>
                {learnings === null ? <p className="lp-bx-muted" role="status">Loading…</p> : <>
                  {learningsAllowed && learnings.length > 0 && <div className="lp-bs-learn">
                    <span className="lp-bs-label">Waiting for your OK · {learnings.length}</span>
                    {learnings.map((row) => (
                      <div key={row.id} className="lp-bs-learn-row">
                        <span>“{row.entity} {row.relation} {row.attribute}”<small>Suggested {relativeTime(row.created_at)}</small></span>
                        <span className="lp-bx-row-actions">
                          <button type="button" className="lp-bx-btn lp-bx-btn-dark lp-bx-btn-sm" disabled={learningBusy === row.id} onClick={() => void handleDecideLearning(row, "approve")}>Keep</button>
                          <button type="button" className="lp-bx-btn lp-bx-btn-sm" disabled={learningBusy === row.id} onClick={() => void handleDecideLearning(row, "reject")}>Forget</button>
                        </span>
                      </div>
                    ))}
                  </div>}
                  {learnedFacts.length > 0 ? (
                    <ul className="lp-bs-facts">
                      {learnedFacts.slice(0, 6).map((row) => <li key={row.id}>{row.entity} {row.relation} {row.attribute}</li>)}
                    </ul>
                  ) : learnings.length === 0 ? <p className="lp-bx-muted">Nothing learned for the team yet.</p> : null}
                  <p className="lp-bx-muted lp-bs-gap">
                    {docs.length > 0 ? `${docs.length} document${docs.length === 1 ? "" : "s"} in this bot’s knowledge. ` : ""}
                    What {project.name} learns in your private chats stays there.
                  </p>
                </>}
              </section>
              <KnowledgeSection creds={creds} activeSpaceId={activeSpaceId} params={params} session={session} searchParams={searchParams} show={show} refreshDocs={refreshDocs} docsLoading={docsLoading} docs={docs} />
            </div>}

            {section === "keys" && <div className="lsb-stack">
              <section className="lp-bx-card" aria-labelledby="bs-keys">
                <h2 id="bs-keys" className="lp-bs-title">Own AI keys</h2>
                <p className="lp-bx-muted">{project.name} uses this Space’s model access. A bring-your-own OpenRouter key is set once for the whole Space, not per bot.</p>
                <div className="lp-bs-save">
                  <span />
                  <Link className="lp-bx-btn lp-bx-btn-sm" href={`/p/${product.slug}/settings`}>Open Space settings</Link>
                </div>
              </section>
            </div>}

            {section === "chats" && <div className="lsb-stack">
              <section className="lp-bx-sub" aria-label="Chats">
              <div className="lp-bs-subhead">
                <h3>Chats</h3>
                {threads.length > 0 && <input className="lp-bs-search" type="search" aria-label="Search chats" placeholder="Search chats…" value={threadQuery} onChange={(e) => setThreadQuery(e.target.value)} />}
              </div>
              {threads.length === 0 ? <p className="lp-bx-muted">No chats yet.</p>
                : visibleThreads.length === 0 ? <p className="lp-bx-muted">No chats match &ldquo;{threadQuery}&rdquo;.</p>
                  : visibleThreads.slice().sort((a, b) => (b.updated_at > a.updated_at ? 1 : -1)).map((t) => {
                    const kind = CHAT_KINDS.find((tier) => tier.id === chatKind(t));
                    return (
                      <Link key={t.id} className="lp-bs-chat" href={botChatHref(product.slug, t.viewer_group_bot_ids?.[0] ?? t.group_host_bot_id ?? t.project_id ?? params.projectId, t.id)}>
                        <span className="lp-bs-chat-text">
                          <strong>{t.title ?? "Untitled thread"}<GroupThreadMark projectIds={t.group_project_ids} projectNames={Object.fromEntries(allProjects.map((x) => [x.id, x.name]))} /></strong>
                          <span>{kind?.label ?? "Chat"} · {relativeTime(t.updated_at)}</span>
                        </span>
                        <span className={`lp-bs-pill ${STATUS_BADGE[t.status] === "green" ? "lp-bs-pill-good" : "lp-bs-pill-muted"}`}>{t.status}</span>
                      </Link>
                    );
                  })}
              <Link
                className="lp-bs-chat bot-files-row"
                href={latestThread ? botChatHref(product.slug, project.id, latestThread.id, { panel: "canvas:deliverable" }) : botHref(product.slug, project.id)}
                aria-disabled={!latestThread}
                onClick={(event) => { if (!latestThread) event.preventDefault(); }}
              >
                <span className="lp-bs-chat-text">
                  <strong>Files &amp; canvases</strong>
                  <span>{latestThread ? "Open in the latest thread's side panel" : "Start a thread to create files and canvases"}</span>
                </span>
                <span aria-hidden="true">›</span>
              </Link>
              </section>
            </div>}

            {section === "groups" && <div className="lsb-stack">
              {creds && project.role !== "space" && <BotSharedProjects spaceId={activeSpaceId} botId={project.id} session={creds} slug={product.slug} />}
              {creds && project.role !== "space" && (
                <BotGroupsList
                  spaceId={activeSpaceId}
                  slug={product.slug}
                  botId={project.id}
                  botName={project.name}
                  session={creds}
                  onNewGroup={() => router.push(`/p/${encodeURIComponent(product.slug)}/bots?new_group=${encodeURIComponent(params.projectId)}`)}
                />
              )}
              <section className="lp-bx-card" aria-labelledby="bs-groups">
                <h2 id="bs-groups" className="lp-bs-title">In group chats</h2>
                <div className="lp-bs-question">
                  <span id="bs-mention-label">Who can @mention {project.name}</span>
                  {canSetMention ? (
                    <div role="radiogroup" aria-labelledby="bs-mention-label" aria-label="Group mention policy" className="lp-bs-radios">
                      {MENTION_OPTIONS.map((option) => (
                        <button
                          key={option.key}
                          type="button"
                          role="radio"
                          aria-checked={botMentionPolicy === option.key}
                          disabled={savingMentionPolicy || mentionPolicyLoadFailed}
                          onClick={() => { if (option.key !== botMentionPolicy) void handleSaveMentionPolicy(option.key); }}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="lp-bx-muted">Only the bot’s owner can change who mentions it in group chats.</p>
                  )}
                  {mentionPolicyLoadFailed && <p role="status" className="lp-bx-error">Couldn't load the saved policy. Refresh this page before changing it.</p>}
                  {savingMentionPolicy && <p role="status" className="lp-bx-muted">Saving…</p>}
                </div>
                {canSetMention && <SessionPresenceToggle botName={project.name} checked={Boolean(project.allow_session_presence)}
                  saving={savingPresence} onChange={(next) => void handleSessionPresence(next)} />}
                <p className="lp-bx-muted lp-bs-gap">Guest bots ask for their access when they’re invited, and the bot’s owner accepts or reduces it on the Bots page.</p>
                {creds && <details className="lp-bs-inline-more">
                  <summary>Coordination proposals</summary>
                  <ProjectCoordinationProposalPanel spaceId={activeSpaceId} projectId={project.id} session={creds} />
                </details>}
              </section>
            </div>}

            {section === "limits" && <div className="lsb-stack">
              <section className="lp-bx-card" aria-labelledby="bs-budget">
                <h2 id="bs-budget" className="lp-bs-title">Budget and schedule</h2>
                <div className="lp-bs-spend">
                  <span>Spend in the last {usageDays === 1 ? "24 hours" : `${usageDays} days`}</span>
                  <strong>{usageLoading ? "…" : usageError || !usageSummary ? "Not available" : `${usageSummary.cost_credits.toLocaleString()} credits`}</strong>
                </div>
                {capShare !== null && avgDaily !== null && <>
                  <span className="lp-bs-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(capShare * 100)} aria-label="Average daily spend against the daily cap">
                    <span style={{ width: `${Math.max(2, capShare * 100)}%` }} />
                  </span>
                  <span className="lp-bx-muted">About {Math.round(avgDaily).toLocaleString()} a day against a cap of {spendCap.toLocaleString()}</span>
                </>}
                <div className="lp-bs-two lp-bs-gap">
                  <label className="lp-bx-field">
                    Daily spend cap (credits, 0 = no cap)
                    <input type="number" min={0} value={draftSpendCap} onChange={(e) => setDraftSpendCap(e.target.value)} />
                  </label>
                  <label className="lp-bx-field">
                    External messages a day per person (0 = no limit)
                    <input type="number" min={0} max={10000} value={draftExternalDailyMessageCap} onChange={(e) => setDraftExternalDailyMessageCap(e.target.value)} />
                  </label>
                  <label className="lp-bx-field">
                    What customers are told while this bot is paused (empty = nothing)
                    <input type="text" maxLength={500} value={draftAwayMessage} onChange={(e) => setDraftAwayMessage(e.target.value)} />
                  </label>
                </div>
                {project.viewer_can_pause && <label className="lp-bs-toggle">
                  <input type="checkbox" checked={!project.bot_paused} disabled={savingPause} onChange={() => void handleBotPauseToggle()} />
                  <span className="lp-bs-switch" aria-hidden="true" />
                  {project.bot_paused ? "Paused: new chats, routines and replies wait" : "Working: takes new chats, routines and replies"}
                </label>}
                <div className="lp-bs-save">
                  <button type="button" className="lp-bx-link lp-bs-left" onClick={() => router.push(`/p/${product.slug}/workflows`)}>Schedules and routines →</button>
                  <button type="button" className="lp-bx-btn lp-bx-btn-dark lp-bx-btn-sm" onClick={() => void handleSaveSettings()} disabled={savingSettings}>
                    {savingSettings ? "Saving…" : "Save settings"}
                  </button>
                </div>
              </section>
              <section className="lp-bx-sub" aria-label="Advanced limits">
              <h3>Advanced limits</h3>
              <div className="lp-bs-two">
                <label className="lp-bx-field">
                  Max threads (0 = unlimited)
                  <input type="number" min={0} value={draftMaxThreads} onChange={(e) => setDraftMaxThreads(e.target.value)} />
                </label>
                <label className="lp-bx-field">
                  Execution ceiling (tier 1-6 script ladder cap)
                  <input type="number" min={1} max={6} value={draftExecutionCeiling} onChange={(e) => setDraftExecutionCeiling(e.target.value)} />
                </label>
              </div>
              <div className="lp-bs-save">
                <span className="lp-bx-muted">Bots are generic workspaces. Templates and extensions configure their capabilities.</span>
                <button type="button" className="lp-bx-btn lp-bx-btn-sm" onClick={() => void handleSaveSettings()} disabled={savingSettings}>{savingSettings ? "Saving…" : "Save settings"}</button>
              </div>
              </section>
              <section className="lp-bx-sub lp-bs-legacy" aria-label="Usage detail">
      <div className="page-header" style={{ marginTop: 24 }}>
        <div className="section-label" style={{ marginBottom: 0 }}>Bot usage</div>
        <label style={{ fontSize: 12, color: "var(--text2)" }}>
          Period{" "}
          <select aria-label="Bot usage period" value={usageDays} onChange={(event) => setUsageDays(Number(event.target.value))}>
            <option value={1}>Last 24 hours</option>
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
          </select>
        </label>
      </div>
      <section aria-label="Bot usage summary" className="settings-block" style={{ padding: 16 }}>
        {usageLoading ? <p role="status" style={{ color: "var(--text3)", margin: 0 }}>Loading bot usage…</p> : usageError ? (
          <p role="status" style={{ color: "var(--text3)", margin: 0 }}>Usage details are available to bot admins. If you are an admin, refresh to try again.</p>
        ) : !usageSummary || usageSummary.event_count === 0 ? (
          <p style={{ color: "var(--text3)", margin: 0 }}>No measured bot usage in this period.</p>
        ) : (
          <>
            <div style={{ display: "flex", gap: 20, flexWrap: "wrap", marginBottom: 14 }}>
              <div><div className="settings-row-label">Priced usage</div><strong>{usageSummary.cost_credits.toLocaleString()} credits</strong></div>
              <div><div className="settings-row-label">Recorded events</div><strong>{usageSummary.event_count.toLocaleString()}</strong></div>
              {usageSummary.unpriced_event_count > 0 && <div><div className="settings-row-label">Unpriced events</div><strong>{usageSummary.unpriced_event_count.toLocaleString()}</strong></div>}
            </div>
            <div style={{ display: "grid", gap: 8 }}>
              {usageSummary.breakdown.map((item, index) => (
                <div key={`${item.event_type}:${item.payer_kind}:${item.installation_id ?? ""}:${item.provider ?? item.connector_provider ?? ""}:${index}`} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", borderTop: "1px solid var(--border)", paddingTop: 8 }}>
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 500 }}>{item.event_type.replaceAll("_", " ")} · {usagePayerLabel(item.payer_kind)}</div>
                    <div style={{ fontSize: 11, color: "var(--text3)" }}>
                      {item.quantity.toLocaleString()} {item.unit} · {item.event_count} event{item.event_count === 1 ? "" : "s"}
                      {item.provider ? ` · ${item.provider}` : ""}{item.connector_provider ? ` · ${item.connector_provider}` : ""}
                      {item.installation_id ? ` · installation ${item.installation_id}` : ""}
                    </div>
                  </div>
                  <span style={{ fontSize: 12, color: item.cost_credits === null ? "var(--text3)" : "var(--text)" }}>
                    {item.unpriced_event_count > 0 ? `Recorded, not charged (${item.unpriced_event_count} unpriced)` : `${(item.cost_credits ?? 0).toLocaleString()} credits`}
                  </span>
                </div>
              ))}
            </div>
            {usageSummary.breakdown.length === 200 && <p style={{ fontSize: 11, color: "var(--text3)", margin: "10px 0 0" }}>Showing the 200 largest usage groups; the totals above include all recorded events.</p>}
          </>
        )}
      </section>
              </section>
            </div>}

            {section === "advanced" && <div className="lsb-stack">
              {creds && <section className="lp-bx-sub" aria-label="Decision review">
              <ProjectDecisionReviewPanel spaceId={activeSpaceId} projectId={project.id} session={creds} />
              </section>}
              <section className="lp-bx-sub lp-bs-legacy" aria-label="Subspaces">
      <details className="project-advanced" open={Boolean(selectedDepartmentId)}>
        <summary>Advanced: subspaces</summary>
      <section aria-label="Bot subspaces" style={{ margin: "0 0 20px", padding: 14, border: "1px solid var(--border)", borderRadius: 10 }}>
        <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Subspaces</div>
        {departmentLoadError ? <output style={{ color: "var(--text3)", fontSize: 12 }}>Subspace links are unavailable. Refresh to try again.</output> : (
          <>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <button type="button" className={`btn btn-sm ${selectedDepartmentId ? "btn-ghost" : "btn-secondary"}`} onClick={() => {
                const next = new URLSearchParams(searchParams.toString()); next.delete("departmentId");
                router.push(`?${next.toString()}`);
              }}>All bot context</button>
              {departments.map((department) => {
                const next = new URLSearchParams(searchParams.toString()); next.set("departmentId", department.id);
                return <button key={department.id} type="button" className={`btn btn-sm ${selectedDepartmentId === department.id ? "btn-secondary" : "btn-ghost"}`} aria-pressed={selectedDepartmentId === department.id} onClick={() => router.push(`?${next.toString()}`)}>
                  {department.name}{department.is_primary ? " · Primary" : ""}
                </button>;
              })}
              {departments.length === 0 && <span style={{ fontSize: 12, color: "var(--text3)" }}>No subspace is linked to this bot.</span>}
            </div>
            {selectedDepartmentId && <div style={{ marginTop: 8, fontSize: 12, color: "var(--text3)" }}>
              Subspace selected: {departments.find((department) => department.id === selectedDepartmentId)?.name}. Project identity and its data remain shared across its linked subspaces.
              {departments.some((department) => department.id === selectedDepartmentId) && <Link href={`/p/${product.slug}/spaces/${activeSpaceId}/departments/${encodeURIComponent(selectedDepartmentId)}`} style={{ marginLeft: 8, color: "var(--accent)" }}>Open subspace bots →</Link>}
            </div>}
            {departmentOptions.some((option) => !departments.some((department) => department.id === option.id)) && (
              <form style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 12, flexWrap: "wrap" }} onSubmit={(event) => { event.preventDefault(); void attachDepartment(departmentToAdd); }}>
                <label htmlFor="project-department-add" style={{ fontSize: 12, color: "var(--text2)" }}>Link another subspace</label>
                <select id="project-department-add" value={departmentToAdd} onChange={(event) => setDepartmentToAdd(event.target.value)} style={{ maxWidth: 240 }}>
                  <option value="">Choose a subspace</option>
                  {departmentOptions.filter((option) => !departments.some((department) => department.id === option.id)).map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
                </select>
                <button type="submit" className="btn btn-secondary btn-sm" disabled={!departmentToAdd || departmentBusy}>{departmentBusy ? "Linking…" : "Link subspace"}</button>
              </form>
            )}
            <form style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10, flexWrap: "wrap" }} onSubmit={(event) => { event.preventDefault(); void createAndAttachDepartment(); }}>
              <label htmlFor="project-department-new" style={{ fontSize: 12, color: "var(--text2)" }}>Create a subspace</label>
              <input id="project-department-new" value={newDepartmentName} onChange={(event) => setNewDepartmentName(event.target.value)} maxLength={120} placeholder="Subspace name" style={{ maxWidth: 240 }} />
              <button type="submit" className="btn btn-secondary btn-sm" disabled={!newDepartmentName.trim() || departmentBusy}>{departmentBusy ? "Creating…" : "Create and link"}</button>
            </form>
          </>
        )}
      </section>
      </details>
              </section>
            </div>}
          </div>
        </div>
      </div>

      <Toast toast={toast} />
    </div>
  );
}
