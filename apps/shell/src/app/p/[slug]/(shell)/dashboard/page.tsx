"use client";

// Dashboard — rebuilt from the Live plan boards LPDash (desktop) and MDash (phone). Owner ruling
// 2026-12-06: pages are rebuilt to the boards, not reskinned. The board's five blocks map to real
// data only:
//   stat tiles      → agent analytics (runs, credits, success) + pending approvals
//   Crew right now  → the space's bots (projects) with status from approvals, live-run steps and
//                     each bot's latest chat
//   Coming up today → enabled scheduled jobs by next run
//   Who worked when → each bot's chat activity spans today (thread created → last update)
//   Finished recently → completed chats, newest first
// Everything the old page showed (analytics extras, space members and apps, assistant autonomy,
// model, effort, scripts, skills, memory, schedules, channels, agents, files) lives in the
// collapsed "More for this space" card at the bottom so nothing is lost.

import * as React from "react";
import Link from "next/link";
import "@/app/live-dash.css";
import { LiveProjectAvatar } from "@/components/live/LivePage";
import { botColor, initialOf } from "@/lib/bot-color";
import { botChatHref, botHref } from "@/lib/bot-routes";
import { subscribeLiveRun, type LiveRunSnapshot } from "@/lib/live-run-bus";
import { ALLOWED_MODELS, GLM_5_3_FLASH_MODEL, effortOptionsForModel, isValidEffortLevel } from "@naelao/billing-core";
import { useProduct } from "@/lib/product-context";
import { useSessionCredentials } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import {
  getAssistantPolicy,
  updateAssistantPolicy,
  updateModelConfig,
  getAssistantMemory,
  getAssistantCapabilities,
  listScheduledJobs,
  listAssistantChannels,
  listAssistantFiles,
  listSessions,
  listAgentDefinitions,
  getMe,
  listMySpaces,
  retrySpaceProvisioning,
  ApiError,
  getShellManifest,
  listSpaceMembers,
  getConnectorStatus,
  listApprovals,
  getSpaceAnalytics,
  listProjects,
  listThreads,
  type Project,
  type ThreadSummary,
  type AssistantPolicy,
  type MemoryFact,
  type AssistantCapabilities,
  type ScheduledJob,
  type ChannelLink,
  type WorkspaceFile,
  type SessionSummary,
  type AgentDefinitionSummary,
  type ProductUserMe,
  type SpaceSummary,
  type ConnectorInfo,
  type PendingApproval,
  type SpaceAnalytics,
} from "@/lib/api";
import { relativeTime } from "@/lib/relativeTime";
import { OnboardingChecklist } from "@/components/onboarding/OnboardingChecklist";
import { onboardingStepsFromAccount, summarizeOnboarding } from "@/lib/onboarding-checklist";
import { ApprovedActionsEditor } from "@/components/ApprovedActionsEditor";
import { canManageSpaceSettings } from "@/lib/roles";
import { presentAutonomyPolicy } from "@naelao/agent-sdk";

/** Same curated allowlist + default the dashboard's own Configuration tab picker uses. An id with
 *  no entry falls back to the id itself. */
const DEFAULT_MODEL = GLM_5_3_FLASH_MODEL;
const MODEL_LABELS: Record<string, string> = {
  "openrouter/z-ai/glm-5.3-flash": "GLM 5.3 Flash — default, cheapest",
  "openrouter/deepseek/deepseek-v4.1-flash-1017": "DeepSeek V4.1 Flash — economy",
  "openrouter/deepseek/deepseek-v4.1-flash-1214": "DeepSeek V4.1 Flash 1214 — cheapest agent",
  "openrouter/anthropic/claude-haiku-5.5": "Claude Haiku 5.5 — fast",
  "openrouter/anthropic/claude-sonnet-5.5": "Claude Sonnet 5.5 — balanced",
  "openrouter/anthropic/claude-opus-5.5": "Claude Opus 5.5 — most capable",
};

type AnalyticsWindow = "7d" | "30d" | "90d";

const WINDOW_OPTIONS: ReadonlyArray<{ key: AnalyticsWindow; label: string }> = [
  { key: "7d", label: "This week" },
  { key: "30d", label: "30 days" },
  { key: "90d", label: "90 days" },
];

function pctChange(n: number | null): string {
  if (n === null) return "";
  const sign = n > 0 ? "+" : n < 0 ? "−" : "±";
  return `${sign}${Math.abs(n)}% vs prior period`;
}

function Avatar({ id, name, size }: { id: string | null | undefined; name: string | null | undefined; size: number }) {
  return (
    <span
      className="ld-avatar"
      aria-hidden="true"
      style={{ width: size, height: size, background: botColor(id ?? name ?? "").hex, fontSize: Math.max(10, Math.round(size * 0.43)) }}
    >
      {initialOf(name)}
    </span>
  );
}

function Stat({
  label,
  value,
  note,
  tone,
  href,
  desktopOnly,
}: {
  label: string;
  value: string;
  note?: string | undefined;
  tone?: "good" | "warn" | "bad" | undefined;
  href?: string | undefined;
  desktopOnly?: boolean | undefined;
}) {
  const className = `ld-card ld-stat${desktopOnly ? " ld-desktop-only" : ""}`;
  const body = (
    <>
      <span className="ld-label">{label}</span>
      <strong>{value}</strong>
      {note ? <span className={`ld-stat-note${tone ? ` ld-${tone}` : ""}`}>{note}</span> : null}
    </>
  );
  return href ? (
    <Link href={href} className={className} style={{ color: "inherit" }}>
      {body}
    </Link>
  ) : (
    <div className={className}>{body}</div>
  );
}

function Line({ left, right }: { left: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="ld-line">
      <span>{left}</span>
      {right !== undefined ? <span>{right}</span> : null}
    </div>
  );
}

function MoreSection({ title, count, children }: { title: string; count?: number | undefined; children: React.ReactNode }) {
  return (
    <section className="ld-section">
      <h3>
        {title}
        {count !== undefined ? <span className="ld-count">{count}</span> : null}
      </h3>
      {children}
    </section>
  );
}

/** A bot counts as working when its live run is in flight, or it was active in the last 15 min. */
const WORKING_WINDOW_MS = 15 * 60_000;
const DONE_STATUSES = new Set(["completed", "complete", "done", "closed", "resolved", "archived"]);

type CrewState = { label: string; tone: "warn" | "good" | "muted" };

function crewState(bot: Project, waiting: number, live: LiveRunSnapshot | undefined, latest: ThreadSummary | undefined, now: number): CrewState {
  if (bot.bot_paused) return { label: "Paused", tone: "muted" };
  if (waiting > 0) return { label: "Needs you", tone: "warn" };
  if (live?.running) return { label: "Working", tone: "good" };
  const last = bot.last_activity_at ? new Date(bot.last_activity_at).getTime() : Number.NaN;
  if (!Number.isNaN(last) && now - last < WORKING_WINDOW_MS) return { label: "Working", tone: "good" };
  if (latest && DONE_STATUSES.has(latest.status)) return { label: "Done", tone: "good" };
  return { label: "Idle", tone: "muted" };
}

function clockLabel(ms: number, now: Date): string {
  const date = new Date(ms);
  const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  if (ms < endOfToday) return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  if (ms < endOfToday + 86_400_000) return "Tmrw";
  return date.toLocaleDateString([], { weekday: "short" });
}

function hourLabel(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

export default function DashboardPage() {
  const product = useProduct();
  const creds = useSessionCredentials();
  const { activeSpaceId, activeSpaceName, isChildSpace } = useActiveSpace();

  // Assistant dashboard state (unchanged from the prior standalone page).
  const [policy, setPolicy] = React.useState<AssistantPolicy | null>(null);
  const [capabilities, setCapabilities] = React.useState<AssistantCapabilities | null>(null);
  const [memory, setMemory] = React.useState<MemoryFact[]>([]);
  const [crons, setCrons] = React.useState<ScheduledJob[]>([]);
  const [channels, setChannels] = React.useState<ChannelLink[]>([]);
  const [files, setFiles] = React.useState<WorkspaceFile[]>([]);
  const [sessions, setSessions] = React.useState<SessionSummary[]>([]);
  const [agents, setAgents] = React.useState<AgentDefinitionSummary[]>([]);

  // Space dashboard state — only fetched/rendered when the active space is a real space.
  const [me, setMe] = React.useState<ProductUserMe | null>(null);
  const [space, setSpace] = React.useState<SpaceSummary | null>(null);
  const [members, setMembers] = React.useState<{ end_user_id: string; role: string }[]>([]);
  const [connectors, setConnectors] = React.useState<ConnectorInfo[]>([]);
  const [approvals, setApprovals] = React.useState<PendingApproval[]>([]);
  const [currentModel, setCurrentModel] = React.useState<string | null>(null);
  const [currentEffort, setCurrentEffort] = React.useState<string | null>(null);
  // The space's bots, for the "Crew right now" card (same list the sidebar reads).
  const [bots, setBots] = React.useState<Project[]>([]);
  // Every thread in the space: who worked when, finished work, each bot's latest chat.
  const [threads, setThreads] = React.useState<ThreadSummary[]>([]);
  // Live plan steps the open chat publishes (same bus the sidebar reads), keyed by bot id.
  const [liveRuns, setLiveRuns] = React.useState<Record<string, LiveRunSnapshot>>({});
  React.useEffect(() => subscribeLiveRun((snap) => setLiveRuns((cur) => ({ ...cur, [snap.botId]: snap }))), []);

  // Analytics — the same real GET /agent-analytics rollup the dedicated /analytics page reads,
  // embedded here so the headline numbers don't need a navigation away from the overview. Fetched
  // on its own effect (keyed on the window toggle too) so switching 7d/30d/90d doesn't re-trigger
  // the whole page's "Loading…" flag or re-fetch every other panel.
  const [analytics, setAnalytics] = React.useState<SpaceAnalytics | null>(null);
  const [analyticsWindow, setAnalyticsWindow] = React.useState<AnalyticsWindow>("7d");
  const [analyticsLoading, setAnalyticsLoading] = React.useState(true);
  const [analyticsError, setAnalyticsError] = React.useState(false);

  const [loading, setLoading] = React.useState(true);
  const [savingPolicy, setSavingPolicy] = React.useState(false);
  const [savingModel, setSavingModel] = React.useState(false);
  const [controlError, setControlError] = React.useState<string | null>(null);
  const [retryingProvisioning, setRetryingProvisioning] = React.useState(false);
  const [provisioningNotice, setProvisioningNotice] = React.useState<string | null>(null);

  const retryFailedSpace = async () => {
    if (!creds || !space || space.space_status !== "error" || (space.role !== "owner" && space.role !== "admin")) return;
    setRetryingProvisioning(true);
    setProvisioningNotice(null);
    try {
      await retrySpaceProvisioning(space.id, creds);
      setSpace({ ...space, space_status: "provisioning" });
      setProvisioningNotice("Space setup was queued. Settings will be available when setup finishes.");
    } catch (error) {
      setProvisioningNotice(error instanceof ApiError && error.errorCode === "provisioning_intent_unavailable"
        ? "Saved Space setup details are unavailable, so this Space cannot be retried. Contact support to restore it."
        : error instanceof Error ? error.message : "Could not retry Space setup.");
    } finally {
      setRetryingProvisioning(false);
    }
  };

  React.useEffect(() => {
    if (!creds || !activeSpaceId) return;
    let cancelled = false;
    setLoading(true);
    // Each panel settles independently: one unavailable endpoint must not blank the whole page.
    const settle = <T,>(p: Promise<T>, set: (v: T) => void) =>
      p.then((v) => { if (!cancelled) set(v); }).catch(() => {});

    const calls: Promise<unknown>[] = [
      settle(getAssistantPolicy(activeSpaceId, creds), setPolicy),
      settle(getAssistantCapabilities(activeSpaceId, creds), setCapabilities),
      settle(getAssistantMemory(activeSpaceId, creds), setMemory),
      settle(listScheduledJobs(activeSpaceId, creds), setCrons),
      settle(listAssistantChannels(activeSpaceId, creds), setChannels),
      settle(listAssistantFiles(activeSpaceId, creds), setFiles),
      settle(listSessions(activeSpaceId, creds), setSessions),
      settle(listAgentDefinitions(activeSpaceId, creds), setAgents),
      // The PRODUCT root, never the active space. A ProductUserDO instance is one per
      // (productId × endUserId), so asking for "me" scoped to a space 404s — which is exactly
      settle(getMe(product.space_id, creds), setMe),
      settle(listApprovals(activeSpaceId, creds), setApprovals),
      settle(listProjects(activeSpaceId, creds), setBots),
      settle(listThreads(activeSpaceId, creds), setThreads),
      // Always fetched (not just for a space): this is where the configured model lives for
      // any space, and it's what previously silently defaulted to an unreachable Claude id with
      // no visible control anywhere (item 79).
      getShellManifest(activeSpaceId, creds)
        .then((m) => {
          if (cancelled) return;
          setCurrentModel(m.model ?? null);
          setCurrentEffort(m.effort ?? null);
        })
        .catch(() => {}),
    ];

    if (isChildSpace) {
      calls.push(
        settle(
          listMySpaces(product.space_id, creds).then((list) => list.find((b) => b.id === activeSpaceId) ?? null),
          setSpace
        ),
        settle(listSpaceMembers(activeSpaceId, creds), setMembers),
        settle(getConnectorStatus(activeSpaceId, creds), setConnectors)
      );
    } else {
      setSpace(null);
      setMembers([]);
      setConnectors([]);
    }

    Promise.allSettled(calls).finally(() => { if (!cancelled) setLoading(false); });

    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [creds, activeSpaceId, isChildSpace, product.space_id]);

  React.useEffect(() => {
    if (!creds || !space || space.space_status !== "provisioning") return;
    let attempts = 0;
    const timer = window.setInterval(() => {
      attempts++;
      void listMySpaces(product.space_id, creds).then(list => {
        const current = list.find(item => item.id === activeSpaceId);
        if (!current) return;
        if (current.space_status === "active") {
          window.clearInterval(timer);
          window.location.reload();
        } else if (current.space_status === "error") {
          window.clearInterval(timer);
          setSpace(current);
          setProvisioningNotice("Space setup failed again. Review the configured Space type and retry when the dependency is available.");
        } else if (attempts >= 30) {
          window.clearInterval(timer);
          setProvisioningNotice("Setup is still running. Refresh this page to check again.");
        }
      }).catch(() => {
        if (attempts >= 30) {
          window.clearInterval(timer);
          setProvisioningNotice("Setup status is unavailable. Refresh this page to check again.");
        }
      });
    }, 4000);
    return () => window.clearInterval(timer);
  }, [activeSpaceId, creds, product.space_id, space]);

  const [analyticsRetryTick, setAnalyticsRetryTick] = React.useState(0);
  React.useEffect(() => {
    if (!creds || !activeSpaceId) return;
    let cancelled = false;
    setAnalyticsLoading(true);
    setAnalyticsError(false);
    getSpaceAnalytics(activeSpaceId, creds, analyticsWindow)
      .then((v) => { if (!cancelled) setAnalytics(v); })
      .catch(() => { if (!cancelled) setAnalyticsError(true); })
      .finally(() => { if (!cancelled) setAnalyticsLoading(false); });
    return () => { cancelled = true; };
  }, [creds, activeSpaceId, analyticsWindow, analyticsRetryTick]);

  // item 79: the guided/autonomous toggle and model picker are real writes, not display-only —
  // gated to the same floor requireSpaceMembership enforces server-side. A plain member (or a
  // non-space/team-mode space, where an end user is never more than "member") sees the same
  // panel read-only. Ranked, not exact-match — see lib/roles.ts for why that distinction is what
  // this pass was reported for.
  const canManageAssistant = canManageSpaceSettings(isChildSpace, space?.role);

  async function setAutonomy(autonomous: boolean) {
    if (!activeSpaceId || !creds) return;
    setSavingPolicy(true);
    setControlError(null);
    try {
      const next = await updateAssistantPolicy(activeSpaceId, creds, { approval_mode: autonomous ? "yolo" : "always_ask" });
      setPolicy(next);
    } catch (err) {
      setControlError(err instanceof Error ? err.message : "Couldn't update autonomy");
    } finally {
      setSavingPolicy(false);
    }
  }

  async function addApprovedAction(action: string) {
    if (!activeSpaceId || !creds || !policy) return;
    setSavingPolicy(true);
    setControlError(null);
    try {
      const next = await updateAssistantPolicy(activeSpaceId, creds, {
        auto_approved_actions: [...policy.auto_approved_actions, action],
      });
      setPolicy(next);
    } catch (err) {
      setControlError(err instanceof Error ? err.message : "Couldn't update the allowlist");
    } finally {
      setSavingPolicy(false);
    }
  }

  async function removeApprovedAction(action: string) {
    if (!activeSpaceId || !creds || !policy) return;
    setSavingPolicy(true);
    setControlError(null);
    try {
      const next = await updateAssistantPolicy(activeSpaceId, creds, {
        auto_approved_actions: policy.auto_approved_actions.filter((a) => a !== action),
      });
      setPolicy(next);
    } catch (err) {
      setControlError(err instanceof Error ? err.message : "Couldn't update the allowlist");
    } finally {
      setSavingPolicy(false);
    }
  }

  async function setModel(model: string) {
    if (!activeSpaceId || !creds) return;
    setSavingModel(true);
    setControlError(null);
    try {
      const keepEffort = currentEffort && isValidEffortLevel(model, currentEffort) ? currentEffort : undefined;
      const next = await updateModelConfig(activeSpaceId, creds, model, keepEffort);
      setCurrentModel(next.model);
      setCurrentEffort(next.effort ?? keepEffort ?? null);
    } catch (err) {
      setControlError(err instanceof Error ? err.message : "Couldn't update the model");
    } finally {
      setSavingModel(false);
    }
  }

  async function setEffort(effort: string) {
    if (!activeSpaceId || !creds) return;
    setSavingModel(true);
    setControlError(null);
    try {
      const next = await updateModelConfig(activeSpaceId, creds, currentModel ?? DEFAULT_MODEL, effort);
      setCurrentEffort(next.effort ?? effort);
    } catch (err) {
      setControlError(err instanceof Error ? err.message : "Couldn't update the effort setting");
    } finally {
      setSavingModel(false);
    }
  }

  if (!creds) return null;

  const autonomyPresentation = presentAutonomyPolicy(policy);
  const modeLabel = autonomyPresentation.label;
  const isAutonomous = policy?.approval_mode === "yolo";

  const heading = isChildSpace ? (space?.name ?? activeSpaceName ?? "Space") : (activeSpaceName ?? product.product_name);
  const connectedApps = connectors.filter((c) => c.connected).length;
  const availableApps = connectors.filter((c) => c.status === "available").length;
  const windowLabel = WINDOW_OPTIONS.find((w) => w.key === analyticsWindow)?.label ?? analyticsWindow;

  const nowMs = Date.now();
  const nowDate = new Date(nowMs);
  const startOfDay = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();

  // ── Bots, their chats and what is waiting on whom ──
  const liveBots = bots.filter((b) => b.status !== "archived");
  const botById = new Map(bots.map((b) => [b.id, b]));
  const visibleThreads = threads.filter((t) => !t.system_internal);
  const threadsByBot = new Map<string, ThreadSummary[]>();
  for (const t of visibleThreads) {
    const ids = new Set([t.project_id, ...(t.group_project_ids ?? [])].filter((x): x is string => Boolean(x)));
    for (const id of ids) {
      const list = threadsByBot.get(id) ?? [];
      list.push(t);
      threadsByBot.set(id, list);
    }
  }
  const latestByBot = new Map<string, ThreadSummary>();
  for (const [id, list] of threadsByBot) {
    latestByBot.set(id, list.reduce((a, b) => (b.updated_at > a.updated_at ? b : a)));
  }
  const botBySession = new Map<string, string>();
  for (const t of visibleThreads) if (t.session_id && t.project_id) botBySession.set(t.session_id, t.project_id);
  const waitingByBot = new Map<string, number>();
  for (const a of approvals) {
    const id = botBySession.get(a.session_id);
    if (id) waitingByBot.set(id, (waitingByBot.get(id) ?? 0) + 1);
  }
  const crew = [...liveBots]
    .sort((x, y) => {
      const wx = waitingByBot.get(x.id) ?? 0;
      const wy = waitingByBot.get(y.id) ?? 0;
      if (wx !== wy) return wy - wx;
      return (y.last_activity_at ?? y.created_at).localeCompare(x.last_activity_at ?? x.created_at);
    })
    .slice(0, 4);

  // ── Coming up ──
  const comingUp = crons
    .filter((j) => j.enabled && j.next_run_at !== null && (j.next_run_at ?? 0) >= nowMs - 60_000)
    .sort((x, y) => (x.next_run_at ?? 0) - (y.next_run_at ?? 0))
    .slice(0, 4);
  const allToday = comingUp.every((j) => (j.next_run_at ?? 0) < startOfDay + 86_400_000);

  // ── Who worked when: chat spans today, 06:00 (or the first activity) → now ──
  const sixAm = startOfDay + 6 * 3_600_000;
  const todaysThreads = visibleThreads.filter((t) => new Date(t.updated_at).getTime() >= startOfDay);
  const earliest = todaysThreads.reduce((m, t) => Math.min(m, Math.max(startOfDay, new Date(t.created_at).getTime())), sixAm);
  const windowStart = Math.min(sixAm, earliest, nowMs - 3_600_000);
  const windowSpan = Math.max(1, nowMs - windowStart);
  const pct = (ms: number) => Math.max(0, Math.min(100, ((ms - windowStart) / windowSpan) * 100));
  const lanes = [...threadsByBot.entries()]
    .map(([botId, list]) => ({
      bot: botById.get(botId),
      botId,
      spans: list
        .filter((t) => new Date(t.updated_at).getTime() >= windowStart)
        .map((t) => {
          const start = Math.max(windowStart, new Date(t.created_at).getTime());
          const end = Math.max(start, new Date(t.updated_at).getTime());
          return { id: t.id, left: pct(start), width: Math.max(1.2, pct(end) - pct(start)), title: t.title ?? "Chat" };
        }),
    }))
    .filter((lane) => lane.bot && lane.spans.length > 0)
    .sort((a, b) => b.spans.length - a.spans.length)
    .slice(0, 5);
  const axis = [0, 1, 2, 3].map((i) => hourLabel(windowStart + (windowSpan * i) / 3));

  // ── Finished recently ──
  const finished = visibleThreads
    .filter((t) => DONE_STATUSES.has(t.status))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .slice(0, 4);
  const latestWork = finished.length > 0 ? finished : [...visibleThreads].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, 4);

  const oldestApproval = approvals.reduce<string | null>((oldest, a) => (oldest === null || a.created_at < oldest ? a.created_at : oldest), null);
  const recentSessions = [...sessions].sort((x, y) => (y.updated_at || y.created_at).localeCompare(x.updated_at || x.created_at)).slice(0, 6);
  const maxDailyRuns = analytics ? Math.max(1, ...analytics.daily.map((d) => d.runs)) : 1;

  const threadHref = (t: ThreadSummary) =>
    botChatHref(product.slug, t.viewer_group_bot_ids?.[0] ?? t.group_host_bot_id ?? t.project_id ?? "", t.id);

  // 11.G3: the first-run checklist reads the same account lists the page already loads. It is hidden
  // once the required steps are done, so it never takes space from an established workspace.
  const onboardingSteps = onboardingStepsFromAccount({
    bots,
    threadCount: threads.length,
    fileCount: files.length,
    channelCount: channels.length,
    memberCount: members.length,
  });
  const onboardingDone = summarizeOnboarding(onboardingSteps).complete;

  return (
    <div className="ld-page">
      <div className="ld-inner">
        <header className="ld-head">
          <h1>Dashboard</h1>
          <span className="ld-head-sub">
            {heading} · {windowLabel.toLowerCase()}
          </span>
          {/* The Space's own status word (browser plan J2.2 reads "error" / "active" exactly). */}
          {isChildSpace && space && (
            <span className={`ld-pill ${space.space_status === "active" ? "ld-pill-good" : "ld-pill-warn"}`}>{space.space_status}</span>
          )}
          <div className="ld-head-actions">
            <label className="ld-period">
              <span className="lp-sr-only" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>Period</span>
              <select aria-label="Period" value={analyticsWindow} onChange={(e) => setAnalyticsWindow(e.target.value as AnalyticsWindow)}>
                {WINDOW_OPTIONS.map((w) => (
                  <option key={w.key} value={w.key}>{w.label}</option>
                ))}
              </select>
            </label>
            <Link href={`/p/${product.slug}/new`} className="ld-btn ld-btn-dark">
              <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true" style={{ flex: "none" }}>
                <path d="M9 4v10M4 9h10" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" />
              </svg>
              New session
            </Link>
          </div>
        </header>

        {space?.space_status === "error" && (
          <div role="status" className="ld-notice">
            <span>Space setup failed, so its settings are temporarily unavailable.</span>
            {(space.role === "owner" || space.role === "admin") && (
              <button type="button" className="ld-btn ld-btn-sm" onClick={() => void retryFailedSpace()} disabled={retryingProvisioning}>
                {retryingProvisioning ? "Retrying setup…" : "Retry setup"}
              </button>
            )}
            {provisioningNotice && <span>{provisioningNotice}</span>}
          </div>
        )}
        {space?.space_status === "provisioning" && provisioningNotice && (
          <div role="status" className="ld-notice">{provisioningNotice}</div>
        )}
        {analyticsError && (
          <div className="ld-notice" role="alert">
            <span>Couldn&apos;t load this week&apos;s numbers.</span>
            <button type="button" className="ld-btn ld-btn-sm" onClick={() => setAnalyticsRetryTick((t) => t + 1)}>Retry</button>
          </div>
        )}

        {!loading && !onboardingDone && (
          <section className="ld-card" aria-label="Getting started">
            <OnboardingChecklist steps={onboardingSteps} />
          </section>
        )}

        {/* Stat tiles — LPDash row of four; MDash keeps the first two. */}
        <div className="ld-stats">
          <Stat
            label="Runs finished"
            value={analytics ? analytics.runs.completed.toLocaleString() : analyticsLoading ? "…" : "—"}
            note={
              analytics
                ? analytics.runs.failed > 0
                  ? `${analytics.runs.failed} failed of ${analytics.runs.total}`
                  : analytics.runs.total > 0 ? "None failed" : "No runs yet"
                : undefined
            }
            tone={analytics && analytics.runs.failed > 0 ? "warn" : undefined}
          />
          <Stat
            label="Waiting on you"
            value={String(approvals.length)}
            note={approvals.length > 0 && oldestApproval ? `Oldest: ${relativeTime(oldestApproval)}` : "Nothing to decide"}
            tone={approvals.length > 0 ? "warn" : undefined}
            href={`/p/${product.slug}/approvals`}
          />
          <Stat
            desktopOnly
            label="Credits used"
            value={analytics ? analytics.credits.used.toLocaleString() : analyticsLoading ? "…" : "—"}
            note={analytics ? (analytics.credits.vs_prior_period !== null ? pctChange(analytics.credits.vs_prior_period) : `Last ${analytics.window_days} days`) : undefined}
            href={`/p/${product.slug}/usage`}
          />
          <Stat
            desktopOnly
            label="Success rate"
            value={analytics?.runs.success_rate != null ? `${Math.round(analytics.runs.success_rate * 100)}%` : analyticsLoading ? "…" : "—"}
            note={analytics ? (analytics.runs.success_rate != null ? "Finished without a redo" : "Not enough runs yet") : undefined}
            tone={analytics?.runs.success_rate != null && analytics.runs.success_rate >= 0.95 ? "good" : undefined}
          />
        </div>

        <div className="ld-row2">
          <section className="ld-card" aria-labelledby="ld-crew-title">
            <div className="ld-card-head">
              <strong id="ld-crew-title">Crew right now</strong>
              <Link className="ld-link" href={`/p/${product.slug}/bots`}>All bots →</Link>
            </div>
            {loading && bots.length === 0 ? (
              <p className="ld-empty" role="status">Loading your crew…</p>
            ) : crew.length === 0 ? (
              <p className="ld-empty">
                No bots yet. <Link className="ld-link" href={`/p/${product.slug}/bots`}>Hire your first bot →</Link>
              </p>
            ) : (
              <div className="ld-crew">
                {crew.map((bot) => {
                  const color = botColor(bot.id);
                  const live = liveRuns[bot.id];
                  const latest = latestByBot.get(bot.id);
                  const waiting = waitingByBot.get(bot.id) ?? 0;
                  const state = crewState(bot, waiting, live, latest, nowMs);
                  const steps = live?.steps ?? [];
                  const step = live?.running && steps.length > 0
                    ? `${steps[steps.length - 1]} · step ${steps.length}`
                    : waiting > 0
                      ? `${waiting} to decide`
                      : latest
                        ? latest.title ?? "Untitled chat"
                        : "No chats yet";
                  const progress = live?.running && steps.length > 0 ? steps.length / (steps.length + 1) : state.label === "Done" ? 1 : 0;
                  const indeterminate = state.label === "Working" && !(live?.running && steps.length > 0);
                  return (
                    <Link
                      key={bot.id}
                      href={latest ? botChatHref(product.slug, bot.id, latest.id) : botHref(product.slug, bot.id)}
                      className="ld-crew-tile"
                      style={{ background: `rgba(${color.rgb},0.06)` }}
                    >
                      <span className="ld-crew-top">
                        <LiveProjectAvatar project={bot} size={28} />
                        <span className="ld-crew-name">
                          <strong>{bot.name}</strong>
                          <span>{bot.role === "space" ? "Space bot" : bot.description || "Bot"}</span>
                        </span>
                        <span className={`ld-crew-status ld-${state.tone === "muted" ? "muted" : state.tone}`} style={state.tone === "muted" ? { color: "var(--lp-muted)" } : undefined}>
                          {state.label}
                        </span>
                      </span>
                      <span className="ld-crew-step">{step}</span>
                      <span className={`ld-bar${indeterminate ? " ld-bar-live" : ""}`} aria-hidden="true">
                        <span style={{ width: `${Math.round(progress * 100)}%`, background: color.hex }} />
                      </span>
                    </Link>
                  );
                })}
              </div>
            )}
          </section>

          <section className="ld-card" aria-labelledby="ld-upcoming-title">
            <div className="ld-card-head">
              <strong id="ld-upcoming-title">{allToday ? "Coming up today" : "Coming up"}</strong>
              <Link className="ld-link" href={`/p/${product.slug}/workflows`}>Schedules →</Link>
            </div>
            {comingUp.length === 0 ? (
              <p className="ld-empty">Nothing scheduled. Ask a bot to do something regularly and it shows up here.</p>
            ) : (
              comingUp.map((j) => {
                const owner = (j.project_id && botById.get(j.project_id)) || null;
                return (
                  <div key={j.id} className="ld-upcoming">
                    <span className="ld-upcoming-time">{clockLabel(j.next_run_at ?? 0, nowDate)}</span>
                    {owner ? <LiveProjectAvatar project={owner} size={20} /> : <Avatar id={j.agent_id ?? j.id} name={j.name} size={20} />}
                    <span className="ld-upcoming-text" title={j.goal ?? j.name}>
                      {owner ? `${owner.name}: ` : ""}
                      {j.name || j.goal || "Scheduled work"}
                    </span>
                  </div>
                );
              })
            )}
          </section>
        </div>

        <div className="ld-row2">
          <section className="ld-card ld-timeline-card" aria-labelledby="ld-when-title">
            <div className="ld-card-head">
              <strong id="ld-when-title">Who worked when</strong>
              <span className="ld-card-meta">{hourLabel(windowStart)} – now</span>
            </div>
            {lanes.length === 0 ? (
              <p className="ld-empty">No bot has worked yet today. Their chats show up here as they run.</p>
            ) : (
              <>
                <div className="ld-timeline" style={{ height: lanes.length * 26 }}>
                  {lanes.map((lane) => {
                    const color = botColor(lane.botId).hex;
                    return (
                      <div key={lane.botId} className="ld-lane">
                        <span className="ld-lane-name">{lane.bot?.name}</span>
                        {lane.spans.map((s) => (
                          <span key={s.id} className="ld-span" title={`${lane.bot?.name}: ${s.title}`} style={{ left: `${s.left}%`, width: `${s.width}%`, background: color }} />
                        ))}
                      </div>
                    );
                  })}
                  <span className="ld-now" style={{ left: "calc(100% - 2px)" }} />
                  <span className="ld-now-label" style={{ left: "calc(100% - 1px)" }}>now</span>
                </div>
                <div className="ld-axis">
                  {axis.map((label, i) => <span key={`${label}-${i}`}>{label}</span>)}
                </div>
              </>
            )}
          </section>

          <section className="ld-card ld-finished-card" aria-labelledby="ld-finished-title">
            <div className="ld-card-head">
              <strong id="ld-finished-title">{finished.length > 0 ? "Finished recently" : "Latest work"}</strong>
              <Link className="ld-link" href={`/p/${product.slug}/sessions`}>All →</Link>
            </div>
            {latestWork.length === 0 ? (
              <p className="ld-empty">Nothing finished yet.</p>
            ) : (
              latestWork.map((t) => {
                const bot = t.project_id ? botById.get(t.project_id) : undefined;
                return (
                  <Link key={t.id} href={threadHref(t)} className="ld-done">
                    {bot ? <LiveProjectAvatar project={bot} size={24} /> : <Avatar id={t.project_id} name={t.title} size={24} />}
                    <span className="ld-done-text">
                      <strong>{t.title ?? "Untitled chat"}</strong>
                      <span>
                        {bot?.name ?? "Bot"} · {relativeTime(t.updated_at)}
                        {finished.length === 0 ? ` · ${t.status.replace(/_/g, " ")}` : ""}
                      </span>
                    </span>
                  </Link>
                );
              })
            )}
          </section>
        </div>

        {/* Everything the earlier dashboard showed, kept but folded away. */}
        <details className="lp-more">
          <summary>
            More for this space
            <span className="lp-more-sub">Analytics, members, apps, assistant settings, memory, files</span>
          </summary>
          <div className="lp-more-body">
            {analytics && (
              <MoreSection title={`Work by day · last ${analytics.window_days} days`}>
                {analytics.daily.every((d) => d.runs === 0 && d.credits === 0) ? (
                  <p className="ld-empty">No activity yet in this window.</p>
                ) : (
                  <div style={{ display: "flex", alignItems: "flex-end", gap: 3, height: 90 }}>
                    {analytics.daily.map((d) => (
                      <span
                        key={d.day}
                        title={`${d.day}: ${d.runs} runs, ${d.credits} credits`}
                        style={{ flex: 1, minWidth: 0, borderRadius: 4, background: "var(--lp-ink)", height: `${Math.max(2, (d.runs / maxDailyRuns) * 100)}%`, opacity: d.runs > 0 ? 1 : 0.15 }}
                      />
                    ))}
                  </div>
                )}
                <p className="ld-empty" style={{ paddingBottom: 0 }}>
                  {analytics.tokens_used.toLocaleString()} tokens · <Link className="ld-link" href={`/p/${product.slug}/analytics`}>Analytics →</Link>
                </p>
              </MoreSection>
            )}

            {analytics && (
              <MoreSection title="Background activity — heartbeats and workspace">
                <div className="ld-mini-stats">
                  <div className="ld-mini-stat"><span className="ld-label">Bots</span><strong>{analytics.structure.projects}</strong></div>
                  <div className="ld-mini-stat"><span className="ld-label">Threads</span><strong>{analytics.structure.threads}</strong></div>
                  <div className="ld-mini-stat"><span className="ld-label">Heartbeats did work</span><strong>{analytics.heartbeats.completed_with_work}</strong></div>
                  <div className="ld-mini-stat"><span className="ld-label">Heartbeats failed</span><strong className={analytics.heartbeats.failed > 0 ? "ld-bad" : undefined}>{analytics.heartbeats.failed}</strong></div>
                </div>
                {analytics.heartbeats.by_trigger.some((t) => t.failed > 0) && (
                  <div style={{ marginTop: 10 }}>
                    {analytics.heartbeats.by_trigger
                      .filter((t) => t.failed > 0)
                      .sort((a, b) => b.failed - a.failed)
                      .map((t) => (
                        <Line key={t.trigger} left={<span style={{ textTransform: "capitalize" }}>{t.trigger.replace(/_/g, " ")}</span>} right={<span className="ld-pill ld-pill-warn">{t.failed} failed</span>} />
                      ))}
                  </div>
                )}
                {analytics.by_agent.length > 0 && (
                  <div style={{ overflowX: "auto", marginTop: 10 }}>
                    <table className="ld-table">
                      <thead>
                        <tr><th>AGENT</th><th>RUNS</th><th>CREDITS</th><th>SUCCESS</th></tr>
                      </thead>
                      <tbody>
                        {analytics.by_agent.slice(0, 5).map((a) => (
                          <tr key={a.agent_id}>
                            <td>{a.agent_id}</td>
                            <td>{a.runs}</td>
                            <td>{a.credits}</td>
                            <td>
                              {a.success_rate !== null ? (
                                <span className={`ld-pill ${a.success_rate >= 0.95 ? "ld-pill-good" : a.success_rate >= 0.8 ? "ld-pill-warn" : "ld-pill-bad"}`}>
                                  {Math.round(a.success_rate * 100)}%
                                </span>
                              ) : "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </MoreSection>
            )}

            {isChildSpace && (
              <div className="ld-grid3">
                <MoreSection title="Your role">
                  <Line left="Role" right={space?.role ?? "…"} />
                  <Line left="Space" right={<Link className="ld-link" href={`/p/${product.slug}/spaces/${activeSpaceId}`}>Manage space →</Link>} />
                </MoreSection>
                <MoreSection title="Members" count={members.length}>
                  {members.length === 0 ? (
                    <p className="ld-empty">No other members.</p>
                  ) : (
                    <div className="ld-scroll">
                      {members.map((m) => <Line key={m.end_user_id} left={m.end_user_id} right={m.role} />)}
                    </div>
                  )}
                </MoreSection>
                <MoreSection title="Connected apps" count={connectedApps}>
                  {connectors.length === 0 ? (
                    <p className="ld-empty">Couldn&apos;t read the connector list.</p>
                  ) : (
                    <div className="ld-scroll">
                      {connectors
                        .filter((c) => c.status === "available")
                        .map((c) => (
                          <Line key={c.id} left={c.name} right={c.connected ? <span className="ld-pill ld-pill-good">Connected</span> : "Not connected"} />
                        ))}
                    </div>
                  )}
                  {availableApps > 0 && <p className="ld-empty" style={{ paddingBottom: 0 }}><Link className="ld-link" href={`/p/${product.slug}/connectors`}>All apps →</Link></p>}
                </MoreSection>
              </div>
            )}

            <MoreSection title="Space bot">
              <div className="ld-setting">
                <span className="ld-setting-text">
                  <strong>Autonomy</strong>
                  <span>{autonomyPresentation.explanation}</span>
                </span>
                {canManageAssistant ? (
                  <span className="ld-seg" role="group" aria-label="Autonomy">
                    <button type="button" aria-pressed={!isAutonomous} disabled={savingPolicy || !isAutonomous} onClick={() => void setAutonomy(false)}>
                      Ask first
                    </button>
                    <button type="button" aria-pressed={isAutonomous} disabled={savingPolicy || isAutonomous} onClick={() => void setAutonomy(true)}>
                      Run within limits
                    </button>
                  </span>
                ) : (
                  <span className="ld-pill">{modeLabel}</span>
                )}
              </div>
              <div className="ld-setting">
                <span className="ld-setting-text">
                  <strong>Model</strong>
                  <span>What the space bot thinks with.</span>
                </span>
                {canManageAssistant ? (
                  <select className="ld-select" aria-label="Model" value={currentModel ?? DEFAULT_MODEL} disabled={savingModel} onChange={(e) => void setModel(e.target.value)}>
                    {ALLOWED_MODELS.map((m) => (
                      <option key={m} value={m}>{MODEL_LABELS[m] ?? m}</option>
                    ))}
                  </select>
                ) : (
                  <span className="ld-pill">{MODEL_LABELS[currentModel ?? DEFAULT_MODEL] ?? currentModel ?? DEFAULT_MODEL}</span>
                )}
              </div>
              <div className="ld-setting">
                <span className="ld-setting-text">
                  <strong>Effort</strong>
                  <span>How far it can reach for a pricier model when it delegates work.</span>
                </span>
                {canManageAssistant ? (
                  <select className="ld-select" aria-label="Effort" value={currentEffort ?? "low"} disabled={savingModel} onChange={(e) => void setEffort(e.target.value)}>
                    {effortOptionsForModel(currentModel ?? DEFAULT_MODEL).map((opt) => (
                      <option key={opt.level} value={opt.level}>{opt.label}</option>
                    ))}
                  </select>
                ) : (
                  <span className="ld-pill">
                    {effortOptionsForModel(currentModel ?? DEFAULT_MODEL).find((o) => o.level === (currentEffort ?? "low"))?.label ?? "Low"}
                  </span>
                )}
              </div>
              <div className="ld-setting" style={{ display: "block" }}>
                <span className="ld-setting-text" style={{ marginBottom: 8 }}>
                  <strong>Pre-approved actions · {policy?.auto_approved_actions?.length ?? 0}</strong>
                  <span>Actions the space bot never needs to ask about.</span>
                </span>
                <div className="ld-legacy">
                  <ApprovedActionsEditor
                    actions={policy?.auto_approved_actions ?? []}
                    canEdit={canManageAssistant}
                    busy={savingPolicy}
                    catalogue={capabilities?.prebuilts.map((p) => ({ script: p.name, description: p.description, operations: p.operations }))}
                    onAdd={(a) => void addApprovedAction(a)}
                    onRemove={(a) => void removeApprovedAction(a)}
                  />
                </div>
              </div>
              {controlError && <p className="ld-error">{controlError}</p>}
              {!canManageAssistant && (
                <p className="ld-empty">
                  {isChildSpace
                    ? "Only the owner or an admin of this space can change autonomy or model."
                    : "Changed by the space owner in the builder dashboard."}
                </p>
              )}
              <p className="ld-empty" style={{ paddingBottom: 0 }}>
                <Link className="ld-link" href={`/p/${product.slug}/dashboard/assistant`}>All space bot settings →</Link>
              </p>
            </MoreSection>

            <div className="ld-grid3">
              <MoreSection title="Built-in scripts" count={capabilities?.prebuilt_count}>
                {capabilities?.prebuilts?.length ? (
                  <div className="ld-scroll">
                    {capabilities.prebuilts.map((p) => (
                      <Line key={p.name} left={<span title={p.description}>{p.name}</span>} right={`${p.operations.length} ops`} />
                    ))}
                  </div>
                ) : (
                  <p className="ld-empty">Couldn&apos;t read the capability list.</p>
                )}
              </MoreSection>
              <MoreSection title="Learned skills" count={capabilities?.skill_count}>
                {capabilities?.skills?.length ? (
                  <div className="ld-scroll">{capabilities.skills.map((s) => <Line key={s.name} left={s.name} />)}</div>
                ) : (
                  <p className="ld-empty">None yet. The space bot writes these itself as it solves things.</p>
                )}
              </MoreSection>
              <MoreSection title="What it remembers" count={memory.length}>
                {memory.length === 0 ? (
                  <p className="ld-empty">Nothing learned yet.</p>
                ) : (
                  <div className="ld-scroll">
                    {memory.slice(0, 20).map((m, i) => (
                      <Line key={`${m.key}-${i}`} left={`${m.key}: ${typeof m.value === "string" ? m.value : JSON.stringify(m.value)}`} right={m.category} />
                    ))}
                  </div>
                )}
              </MoreSection>
              <MoreSection title="Scheduled work" count={crons.length}>
                {crons.length === 0 ? (
                  <p className="ld-empty">Nothing scheduled.</p>
                ) : (
                  <div className="ld-scroll">
                    {crons.map((j) => <Line key={j.id} left={j.name || j.id} right={j.enabled ? j.cron_expression : "paused"} />)}
                  </div>
                )}
              </MoreSection>
              <MoreSection title="Channels" count={channels.length}>
                {channels.length === 0 ? (
                  <p className="ld-empty">No channels connected.</p>
                ) : (
                  channels.map((c) => (
                    <Line key={c.channel} left={<span style={{ textTransform: "capitalize" }}>{c.channel}</span>} right={c.enabled ? "Connected" : "Off"} />
                  ))
                )}
              </MoreSection>
              <MoreSection title="Agents in this space" count={agents.length}>
                {agents.length === 0 ? (
                  <p className="ld-empty">No specialist agents configured.</p>
                ) : (
                  <div className="ld-scroll">
                    {agents.slice(0, 10).map((a) => (
                      <Line
                        key={a.id}
                        left={<Link href={`/p/${product.slug}/agents/${encodeURIComponent(a.id)}`} style={{ textDecoration: "none" }}>{a.name || a.id}</Link>}
                        right={<Link className="ld-link" href={`/p/${product.slug}/agents/${encodeURIComponent(a.id)}`}>Configure</Link>}
                      />
                    ))}
                  </div>
                )}
                <p className="ld-empty" style={{ paddingBottom: 0 }}><Link className="ld-link" href={`/p/${product.slug}/discover?tab=workers`}>All agents →</Link></p>
              </MoreSection>
              <MoreSection title="Recent conversations" count={recentSessions.length}>
                {recentSessions.length === 0 ? (
                  <p className="ld-empty">No conversations yet.</p>
                ) : (
                  recentSessions.map((s) => (
                    <Line
                      key={s.id}
                      left={<Link href={`/p/${product.slug}/sessions/${s.id}`} style={{ textDecoration: "none" }}>{s.title || "Untitled conversation"}</Link>}
                      right={relativeTime(s.updated_at || s.created_at)}
                    />
                  ))
                )}
              </MoreSection>
              <MoreSection title="Workspace files" count={files.length}>
                {files.length === 0 ? (
                  <p className="ld-empty">No files yet.</p>
                ) : (
                  <div className="ld-scroll">
                    {files.slice(0, 25).map((f) => <Line key={f.path} left={f.path} right={`${Math.max(1, Math.round(f.size / 1024))} KB`} />)}
                  </div>
                )}
              </MoreSection>
              <MoreSection title="Account">
                <Line left="Signed in as" right={me?.email ?? me?.display_name ?? "—"} />
              </MoreSection>
            </div>
          </div>
        </details>
      </div>
    </div>
  );
}
