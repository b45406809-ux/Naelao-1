"use client";


// The Dashboard — a merged BUSINESS dashboard + ASSISTANT dashboard for whichever space is
// currently active (formerly two separate surfaces: this page used to be assistant-only, and a
// space's key numbers only lived buried in its own /spaces/:id management page). Renamed from
// "Assistant" and moved to the top of the sidebar, above Discover, since it's the first thing
// worth seeing when you open a space.
//
// Built on the real design system (Card/CardLabel/CardValue, .section-label, .settings-block/
// .settings-row) rather than one-off inline styling, so it reads consistently with the rest of
// the shell instead of as a bolted-on panel.
//
// Every panel is a read-only consumer of an already-built endpoint; nothing here fabricates a
// number it cannot actually read. Deep management (invites, payout destinations, connecting
// apps, adding products) stays on the space's own /spaces/:id page — this is an overview with
// a link there, not a re-implementation of it.
//
// Authoring — writing a skill, editing the system prompt — is deliberately NOT here. Those are
// builder operations against the operator's own accumulated work, and the end-user shell is a
// structurally different population; the builder dashboard is where that belongs.

import * as React from "react";
import Link from "next/link";
import { Badge } from "@naelao/ui";
import { LiveBotAvatar, LiveCard, LiveChips, LivePage, LivePageHeader, LiveStat, type LiveTone } from "@/components/live/LivePage";
import { botColor } from "@/lib/bot-color";
import { botHref } from "@/lib/bot-routes";
import "@/app/live-pages-core-dash.css";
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
  type Project,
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
import { ApprovedActionsEditor } from "@/components/ApprovedActionsEditor";
import { canManageSpaceSettings } from "@/lib/roles";
import { presentAutonomyPolicy } from "@naelao/agent-sdk";

/** Same curated allowlist + default the dashboard's own Configuration tab picker uses — kept as
 *  a parallel copy rather than a new shared export (this codebase's own precedent for a small
 *  duplicated label map, e.g. mcp-hub/credentials each holding their own token helper — see
 *  item 58). An id with no entry falls back to the id itself. */
const DEFAULT_MODEL = GLM_5_3_FLASH_MODEL;
const MODEL_LABELS: Record<string, string> = {
  "openrouter/z-ai/glm-5.3-flash": "GLM 5.3 Flash — default, cheapest",
  "openrouter/deepseek/deepseek-v4.1-flash-1017": "DeepSeek V4.1 Flash — economy",
  "openrouter/anthropic/claude-haiku-5.5": "Claude Haiku 5.5 — fast",
  "openrouter/anthropic/claude-sonnet-5.5": "Claude Sonnet 5.5 — balanced",
  "openrouter/anthropic/claude-opus-5.5": "Claude Opus 5.5 — most capable",
};



function pctChange(n: number | null): string {
  if (n === null) return "";
  const sign = n > 0 ? "↑" : n < 0 ? "↓" : "→";
  return `${sign} ${Math.abs(n)}% vs prior period`;
}

type AnalyticsWindow = "7d" | "30d" | "90d";

// A KPI tile in the Live plan style. When `href` is set the whole tile is a real link (e.g.
// "Waiting on you" -> /approvals) — only for a number that has somewhere useful to go.
function Stat({
  label,
  value,
  sub,
  tone,
  href,
}: {
  label: string;
  value: string;
  sub?: string | undefined;
  tone?: LiveTone | undefined;
  href?: string | undefined;
}) {
  const body = <LiveStat label={label} value={value} {...(sub !== undefined ? { note: sub } : {})} {...(tone ? { tone } : {})} />;
  return href ? <Link href={href} style={{ textDecoration: "none", color: "inherit", display: "flex", flexDirection: "column" }}>{body}</Link> : body;
}

function SectionHeading({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", margin: "12px 0 0" }}>
      <div className="lp-label">{children}</div>
      {action}
    </div>
  );
}

// A titled list card with a count — the boxed panels below the overview.
function Panel({
  title,
  count,
  children,
}: {
  title: string;
  count?: number | undefined;
  children: React.ReactNode;
}) {
  return (
    <LiveCard
      title={
        <>
          {title}
          {count !== undefined && <span style={{ color: "var(--lp-muted)", fontWeight: 400, marginLeft: 6 }}>{count}</span>}
        </>
      }
    >
      <div style={{ fontSize: 12.5, color: "var(--lp-muted)" }}>{children}</div>
    </LiveCard>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <div className="lp-note" style={{ padding: "4px 0" }}>{children}</div>;
}

function Row({ left, right }: { left: React.ReactNode; right?: React.ReactNode | undefined }) {
  return (
    <div className="lp-mini-row">
      <div>{left}</div>
      {right !== undefined && <div>{right}</div>}
    </div>
  );
}

/** A bot is "working" when it was active in the last 15 minutes. Coarse on purpose: the
 *  project list carries last_activity_at, not a live run state (the sidebar's live plan has that). */
const WORKING_WINDOW_MS = 15 * 60_000;

function crewStatus(bot: Project, now: number): { label: string; tone: LiveTone } {
  if (bot.bot_paused) return { label: "Paused", tone: "muted" };
  const last = bot.last_activity_at ? new Date(bot.last_activity_at).getTime() : Number.NaN;
  if (!Number.isNaN(last) && now - last < WORKING_WINDOW_MS) return { label: "Working", tone: "good" };
  return { label: "Idle", tone: "muted" };
}

function upcomingLabel(ms: number, now: Date): string {
  const date = new Date(ms);
  const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  if (ms < endOfToday) return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  if (ms < endOfToday + 86_400_000) return "Tmrw";
  return date.toLocaleDateString([], { weekday: "short" });
}

const WINDOW_OPTIONS: ReadonlyArray<{ key: AnalyticsWindow; label: string }> = [
  { key: "7d", label: "This week" },
  { key: "30d", label: "30 days" },
  { key: "90d", label: "90 days" },
];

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

  const nowMs = Date.now();
  const nowDate = new Date(nowMs);
  const windowLabel = WINDOW_OPTIONS.find((w) => w.key === analyticsWindow)?.label ?? analyticsWindow;
  const crew = [...bots]
    .filter((b) => b.status !== "archived")
    .sort((x, y) => (y.last_activity_at ?? y.created_at).localeCompare(x.last_activity_at ?? x.created_at));
  const botById = new Map(bots.map((b) => [b.id, b]));
  const comingUp = crons
    .filter((j) => j.enabled && j.next_run_at !== null)
    .sort((x, y) => (x.next_run_at ?? 0) - (y.next_run_at ?? 0))
    .slice(0, 5);
  const oldestApproval = approvals.reduce<string | null>((oldest, a) => (oldest === null || a.created_at < oldest ? a.created_at : oldest), null);
  const recentSessions = [...sessions].sort((x, y) => (y.updated_at || y.created_at).localeCompare(x.updated_at || x.created_at)).slice(0, 6);
  const maxDailyRuns = analytics ? Math.max(1, ...analytics.daily.map((d) => d.runs)) : 1;

  return (
    <LivePage>
      <LivePageHeader
        title="Dashboard"
        sub={
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            {heading} · {windowLabel.toLowerCase()}
            {isChildSpace && space && (
              <Badge color={space.space_status === "active" ? "green" : "amber"}>{space.space_status}</Badge>
            )}
          </span>
        }
        actions={
          <>
            <LiveChips label="Period" options={WINDOW_OPTIONS} value={analyticsWindow} onChange={setAnalyticsWindow} />
            {space?.space_status === "error" && (space.role === "owner" || space.role === "admin") && (
              <button type="button" className="lp-btn" onClick={() => void retryFailedSpace()} disabled={retryingProvisioning}>
                {retryingProvisioning ? "Retrying setup…" : "Retry setup"}
              </button>
            )}
            {isChildSpace && (
              <Link href={`/p/${product.slug}/spaces/${activeSpaceId}`} className="lp-btn">
                Manage space
              </Link>
            )}
            <Link href={`/p/${product.slug}/new`} className="lp-btn lp-btn-primary">
              <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true" style={{ flex: "none" }}><path d="M9 4v10M4 9h10" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" /></svg>
              New session
            </Link>
          </>
        }
      />
      <p className="lp-note" style={{ marginTop: -8 }}>
        {isChildSpace
          ? `Your role: ${space?.role ?? "…"} — the assistant is always on and works across every project here.`
          : "Always on. Works across every project in this space, and can be reached over your connected channels."}
      </p>

      {space?.space_status === "error" && (
        <div role="status" className="lp-card" style={{ padding: 14, color: "var(--lp-muted)" }}>
          Space setup failed, so its settings are temporarily unavailable. An owner or admin can retry setup.
          {provisioningNotice && <div style={{ marginTop: 6 }}>{provisioningNotice}</div>}
        </div>
      )}
      {space?.space_status === "provisioning" && provisioningNotice && (
        <div role="status" className="lp-note">{provisioningNotice}</div>
      )}

      {loading && <div className="lp-note">Loading…</div>}
      {analyticsError && (
        <div className="lp-alert">
          Couldn&apos;t load analytics.
          <button type="button" className="lp-btn lp-btn-sm" onClick={() => setAnalyticsRetryTick((t) => t + 1)}>
            Retry
          </button>
        </div>
      )}

      {/* KPI row — the numbers worth seeing at a glance, all from real endpoints. */}
      <div className="lp-stats">
        {analytics ? (
          <Stat
            label="Runs finished"
            value={analytics.runs.completed.toLocaleString()}
            sub={analytics.runs.failed > 0 ? `${analytics.runs.failed} failed of ${analytics.runs.total}` : `${analytics.runs.total} runs, none failed`}
            tone={analytics.runs.failed > 0 ? "warn" : undefined}
          />
        ) : analyticsLoading ? (
          <Stat label="Runs finished" value="…" />
        ) : null}
        <Stat
          label="Waiting on you"
          value={String(approvals.length)}
          sub={approvals.length > 0 && oldestApproval ? `Oldest: ${relativeTime(oldestApproval)}` : "Nothing to decide"}
          tone={approvals.length > 0 ? "warn" : undefined}
          href={approvals.length > 0 ? `/p/${product.slug}/approvals` : undefined}
        />
        {analytics && (
          <Stat
            label="Credits used"
            value={analytics.credits.used.toLocaleString()}
            sub={analytics.credits.vs_prior_period !== null ? pctChange(analytics.credits.vs_prior_period) : `Last ${analytics.window_days} days`}
          />
        )}
        {analytics && (
          <Stat
            label="Success rate"
            value={analytics.runs.success_rate !== null ? `${Math.round(analytics.runs.success_rate * 100)}%` : "—"}
            sub={`Across ${analytics.by_agent.length} agent${analytics.by_agent.length === 1 ? "" : "s"} · ${analytics.tokens_used >= 1000 ? `${(analytics.tokens_used / 1000).toFixed(1)}k` : analytics.tokens_used} tokens`}
          />
        )}
      </div>

      <div className="lp-grid lp-grid-main">
        <LiveCard title="Crew right now" action={<Link className="lp-link" href={`/p/${product.slug}/bots`}>All bots →</Link>}>
          {crew.length === 0 ? (
            <Empty>No bots yet. Hire one from the Bots page.</Empty>
          ) : (
            <div className="lp-crew-grid">
              {crew.slice(0, 6).map((bot) => {
                const color = botColor(bot.id);
                const status = crewStatus(bot, nowMs);
                return (
                  <Link key={bot.id} href={botHref(product.slug, bot.id)} className="lp-crew-tile" style={{ background: `rgba(${color.rgb},0.06)` }}>
                    <span className="lp-crew-top">
                      <LiveBotAvatar id={bot.id} name={bot.name} size={28} />
                      <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
                        <strong style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{bot.name}</strong>
                        <span className="lp-crew-desc">{bot.role === "space" ? "Space bot" : bot.description || "Bot"}</span>
                      </span>
                      <span className={`lp-crew-status${status.tone === "good" ? " lp-tone-good" : ""}`} style={status.tone === "muted" ? { color: "var(--lp-muted)" } : undefined}>
                        {status.label}
                      </span>
                    </span>
                    <span className="lp-crew-desc">
                      {bot.last_activity_at ? `Last active ${relativeTime(bot.last_activity_at)}` : "No activity yet"}
                    </span>
                  </Link>
                );
              })}
            </div>
          )}
        </LiveCard>

        <LiveCard title="Coming up" action={<Link className="lp-link" href={`/p/${product.slug}/workflows`}>Schedules →</Link>}>
          {comingUp.length === 0 ? (
            <Empty>Nothing scheduled. Ask a bot to do something on a recurring basis and it will appear here.</Empty>
          ) : (
            comingUp.map((j) => {
              const owner = (j.project_id && botById.get(j.project_id)) || null;
              return (
                <div key={j.id} className="lp-upcoming">
                  <span className="lp-upcoming-time">{upcomingLabel(j.next_run_at ?? 0, nowDate)}</span>
                  <LiveBotAvatar id={owner?.id ?? j.agent_id ?? j.id} name={owner?.name ?? j.name} size={20} />
                  <span className="lp-upcoming-text" title={j.goal ?? j.name}>{owner ? `${owner.name}: ` : ""}{j.name || j.id}</span>
                </div>
              );
            })
          )}
        </LiveCard>
      </div>

      <div className="lp-grid lp-grid-main">
        <LiveCard
          title="Work by day"
          sub={analytics ? `Runs per day · last ${analytics.window_days} days` : undefined}
          action={<Link className="lp-link" href={`/p/${product.slug}/analytics`}>Full page →</Link>}
        >
          {analyticsLoading && !analytics ? (
            <Empty>Loading…</Empty>
          ) : !analytics || analytics.daily.every((d) => d.runs === 0 && d.credits === 0) ? (
            <Empty>No activity yet in this window.</Empty>
          ) : (
            <>
              <div className="lp-daybars">
                {analytics.daily.map((d) => (
                  <span
                    key={d.day}
                    title={`${d.day}: ${d.runs} runs, ${d.credits} credits`}
                    style={{ height: `${Math.max(2, (d.runs / maxDailyRuns) * 100)}%`, opacity: d.runs > 0 ? 1 : 0.15 }}
                  />
                ))}
              </div>
              <div className="lp-daybars-axis">
                <span>{analytics.daily[0]?.day}</span>
                <span>{analytics.daily[analytics.daily.length - 1]?.day}</span>
              </div>
            </>
          )}
        </LiveCard>

        <LiveCard title="Recent conversations" action={<Link className="lp-link" href={`/p/${product.slug}/sessions`}>All →</Link>}>
          {recentSessions.length === 0 ? (
            <Empty>No conversations yet.</Empty>
          ) : (
            <div className="lp-list">
              {recentSessions.map((s) => (
                <Link key={s.id} className="lp-row" href={`/p/${product.slug}/sessions/${s.id}`} style={{ minHeight: 44 }}>
                  <span className="lp-row-text">
                    <strong>{s.title || "Untitled conversation"}</strong>
                    <span>{s.status.replace(/_/g, " ")} · {relativeTime(s.updated_at || s.created_at)}</span>
                  </span>
                </Link>
              ))}
            </div>
          )}
        </LiveCard>
      </div>

      {analytics && (
        <>
          {/* Background activity — heartbeats/crons wake the assistant whether or not anyone is
              watching; this is what makes that work (and when it's failing) visible. */}
          <SectionHeading>Background activity — heartbeats &amp; workspace</SectionHeading>
          <div className="lp-stats">
            <Stat label="Projects" value={String(analytics.structure.projects)} sub="Workspaces in this space" />
            <Stat label="Threads" value={String(analytics.structure.threads)} sub="Across all projects" />
            <Stat
              label="Heartbeats — did work"
              value={String(analytics.heartbeats.completed_with_work)}
              sub="Wake-ups that took real action"
              tone={analytics.heartbeats.completed_with_work > 0 ? "good" : undefined}
            />
            <Stat
              label="Heartbeats — failed"
              value={String(analytics.heartbeats.failed)}
              tone={analytics.heartbeats.failed > 0 ? "bad" : undefined}
              sub={
                analytics.heartbeats.failed + analytics.heartbeats.completed_with_work > 0
                  ? `${Math.round((analytics.heartbeats.failed / Math.max(1, analytics.heartbeats.failed + analytics.heartbeats.completed_with_work)) * 100)}% of wake-ups`
                  : "No wake-ups yet"
              }
            />
          </div>

          {(analytics.heartbeats.by_trigger.some((t) => t.failed > 0) || analytics.by_agent.length > 0) && (
            <div className="lp-grid lp-grid-2">
              {/* Which KIND of wake-up is failing — only when something actually failed. */}
              {analytics.heartbeats.by_trigger.some((t) => t.failed > 0) && (
                <LiveCard title="Failures by trigger">
                  <div className="lp-list">
                    {analytics.heartbeats.by_trigger
                      .filter((t) => t.failed > 0)
                      .sort((a, b) => b.failed - a.failed)
                      .map((t) => (
                        <div className="lp-row" key={t.trigger} style={{ minHeight: 44 }}>
                          <span className="lp-row-text"><strong style={{ textTransform: "capitalize" }}>{t.trigger.replace(/_/g, " ")}</strong></span>
                          <span className="lp-row-end"><span className="lp-chip lp-pill-warn">{t.failed} failed</span></span>
                        </div>
                      ))}
                  </div>
                </LiveCard>
              )}
              {analytics.by_agent.length > 0 && (
                <LiveCard title="Agents" sub="Runs, credits and success">
                  <div style={{ overflowX: "auto" }}>
                    <table className="data-table">
                      <thead>
                        <tr><th>Agent</th><th>Runs</th><th>Credits</th><th>Success rate</th></tr>
                      </thead>
                      <tbody>
                        {analytics.by_agent.slice(0, 5).map((a) => (
                          <tr key={a.agent_id}>
                            <td className="cell-primary">{a.agent_id}</td>
                            <td>{a.runs}</td>
                            <td>{a.credits}</td>
                            <td>
                              {a.success_rate !== null ? (
                                <span className={`lp-chip ${a.success_rate >= 0.95 ? "lp-pill-good" : a.success_rate >= 0.8 ? "lp-pill-warn" : "lp-pill-bad"}`}>
                                  {Math.round(a.success_rate * 100)}%
                                </span>
                              ) : "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </LiveCard>
              )}
            </div>
          )}
        </>
      )}

      {isChildSpace && (
        <>
          <SectionHeading action={<Link className="lp-link" href={`/p/${product.slug}/spaces/${activeSpaceId}`}>Manage →</Link>}>
            Space
          </SectionHeading>
          <div className="lp-stats">
            <Stat label="Members" value={String(members.length)} href={`/p/${product.slug}/spaces/${activeSpaceId}`} />
            <Stat
              label="Connected apps"
              value={String(connectedApps)}
              sub={availableApps > 0 ? `of ${availableApps} available` : undefined}
              href={`/p/${product.slug}/connectors`}
            />
          </div>
          <div className="lp-dash-more">
            {/* Counts the apps actually CONNECTED, which is what the title claims (not the whole
                catalogue, which used to read "Connected apps 33" with nothing connected). */}
            <Panel title="Connected apps" count={connectedApps}>
              {connectors.length === 0 ? (
                <Empty>Couldn&apos;t read the connector list.</Empty>
              ) : (
                connectors
                  .filter((c) => c.status === "available")
                  .map((c) => <Row key={c.id} left={c.name} right={c.connected ? <span className="lp-chip lp-pill-good">Connected</span> : "Not connected"} />)
              )}
            </Panel>

            <Panel title="Members" count={members.length}>
              {members.length === 0 ? (
                <Empty>No other members.</Empty>
              ) : (
                members.map((m) => <Row key={m.end_user_id} left={m.end_user_id} right={m.role} />)
              )}
            </Panel>
          </div>
        </>
      )}

      <SectionHeading
        action={
          <Link className="lp-link" href={`/p/${product.slug}/dashboard/assistant`}>
            Assistant settings →
          </Link>
        }
      >
        Assistant
      </SectionHeading>
      <div className="lp-dash-more">
        <Panel title="Configuration">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div>
              <Row left="Autonomy" right={canManageAssistant ? undefined : modeLabel} />
              <div style={{ fontSize: 11, color: "var(--text3)" }}>{autonomyPresentation.explanation}</div>
            </div>
            {canManageAssistant && (
              <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                <button
                  type="button"
                  className={isAutonomous ? "btn btn-secondary" : "btn btn-primary"}
                  disabled={savingPolicy || !isAutonomous}
                  onClick={() => void setAutonomy(false)}
                  style={{ padding: "4px 10px", fontSize: 11.5 }}
                >
                  Ask first
                </button>
                <button
                  type="button"
                  className={isAutonomous ? "btn btn-primary" : "btn btn-secondary"}
                  disabled={savingPolicy || isAutonomous}
                  onClick={() => void setAutonomy(true)}
                  style={{ padding: "4px 10px", fontSize: 11.5 }}
                >
                  Run within limits
                </button>
              </div>
            )}
          </div>
          <Row left="Pre-approved actions" right={String(policy?.auto_approved_actions?.length ?? 0)} />
          <ApprovedActionsEditor
            actions={policy?.auto_approved_actions ?? []}
            canEdit={canManageAssistant}
            busy={savingPolicy}
            catalogue={capabilities?.prebuilts.map((p) => ({ script: p.name, description: p.description, operations: p.operations }))}
            onAdd={(a) => void addApprovedAction(a)}
            onRemove={(a) => void removeApprovedAction(a)}
          />

          <div style={{ marginTop: 14, paddingTop: 10, borderTop: "1px solid var(--border)" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <span style={{ fontSize: 12.5 }}>Model</span>
              {canManageAssistant ? (
                <select
                  value={currentModel ?? DEFAULT_MODEL}
                  disabled={savingModel}
                  onChange={(e) => void setModel(e.target.value)}
                  style={{
                    fontSize: 11.5, padding: "3px 6px", borderRadius: 6, border: "1px solid var(--border)",
                    background: "var(--bg)", color: "var(--text1)", maxWidth: 220,
                  }}
                >
                  {ALLOWED_MODELS.map((m) => (
                    <option key={m} value={m}>{MODEL_LABELS[m] ?? m}</option>
                  ))}
                </select>
              ) : (
                <span style={{ fontSize: 11.5, color: "var(--text3)" }}>
                  {MODEL_LABELS[currentModel ?? DEFAULT_MODEL] ?? currentModel ?? DEFAULT_MODEL}
                </span>
              )}
            </div>
          </div>

          <div style={{ marginTop: 8 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <span style={{ fontSize: 12.5 }}>Effort</span>
              {canManageAssistant ? (
                <select
                  value={currentEffort ?? "low"}
                  disabled={savingModel}
                  onChange={(e) => void setEffort(e.target.value)}
                  style={{
                    fontSize: 11.5, padding: "3px 6px", borderRadius: 6, border: "1px solid var(--border)",
                    background: "var(--bg)", color: "var(--text1)", maxWidth: 220,
                  }}
                >
                  {effortOptionsForModel(currentModel ?? DEFAULT_MODEL).map((opt) => (
                    <option key={opt.level} value={opt.level}>{opt.label}</option>
                  ))}
                </select>
              ) : (
                <span style={{ fontSize: 11.5, color: "var(--text3)" }}>
                  {effortOptionsForModel(currentModel ?? DEFAULT_MODEL).find((o) => o.level === (currentEffort ?? "low"))?.label ?? "Low"}
                </span>
              )}
            </div>
            <p style={{ fontSize: 10.5, color: "var(--text3)", margin: "4px 0 0", lineHeight: 1.5 }}>
              How far it can reach for a pricier model when it delegates work.
            </p>
          </div>

          {controlError && (
            <div style={{ marginTop: 8, fontSize: 11.5, color: "#dc2626" }}>{controlError}</div>
          )}
          {!canManageAssistant && (
            <div style={{ marginTop: 10, fontSize: 11.5, color: "var(--text3)" }}>
              {isChildSpace
                ? "Only the owner or an admin of this space can change autonomy or model."
                : "Changed by the space owner in the builder dashboard."}
            </div>
          )}
          <div style={{ marginTop: 12, paddingTop: 10, borderTop: "1px solid var(--border)" }}>
            <Link href={`/p/${product.slug}/dashboard/assistant`} style={{ fontSize: 12, color: "var(--accent)", textDecoration: "none" }}>
              All assistant settings →
            </Link>
          </div>
        </Panel>

        <Panel title="Built-in scripts" count={capabilities?.prebuilt_count}>
          {capabilities?.prebuilts?.length ? (
            <div style={{ maxHeight: 220, overflowY: "auto" }}>
              {capabilities.prebuilts.map((p) => (
                <Row key={p.name} left={<span title={p.description}>{p.name}</span>} right={`${p.operations.length} ops`} />
              ))}
            </div>
          ) : (
            <Empty>Couldn&apos;t read the capability list.</Empty>
          )}
        </Panel>

        <Panel title="Learned skills" count={capabilities?.skill_count}>
          {capabilities?.skills?.length ? (
            <div style={{ maxHeight: 220, overflowY: "auto" }}>
              {capabilities.skills.map((s) => <Row key={s.name} left={s.name} />)}
            </div>
          ) : (
            <Empty>
              None yet. The assistant writes these itself as it solves things — they build up with use rather than
              being added by hand.
            </Empty>
          )}
        </Panel>

        <Panel title="What it remembers" count={memory.length}>
          {memory.length === 0 ? (
            <Empty>Nothing learned yet.</Empty>
          ) : (
            <div style={{ maxHeight: 220, overflowY: "auto" }}>
              {memory.slice(0, 20).map((m, i) => (
                <Row
                  key={`${m.key}-${i}`}
                  left={`${m.key}: ${typeof m.value === "string" ? m.value : JSON.stringify(m.value)}`}
                  right={m.category}
                />
              ))}
            </div>
          )}
        </Panel>

        <Panel title="Scheduled work" count={crons.length}>
          {crons.length === 0 ? (
            <Empty>Nothing scheduled. Ask the assistant to do something on a recurring basis and it will appear here.</Empty>
          ) : (
            crons.map((j) => <Row key={j.id} left={j.name || j.id} right={j.enabled ? j.cron_expression : "paused"} />)
          )}
        </Panel>

        <Panel title="Channels" count={channels.length}>
          {channels.length === 0 ? (
            <Empty>No channels connected. Connect Slack, Discord, email or WhatsApp to reach the assistant there.</Empty>
          ) : (
            channels.map((c) => (
              <Row key={c.channel} left={<span style={{ textTransform: "capitalize" }}>{c.channel}</span>} right={c.enabled ? "Connected" : "Off"} />
            ))
          )}
        </Panel>

        <Panel title="Agents in this space" count={agents.length}>
          {agents.length === 0 ? (
            <Empty>No specialist agents configured.</Empty>
          ) : (
            <div style={{ maxHeight: 320, overflowY: "auto" }}>
              {agents.slice(0, 10).map((a) => (
                <Row
                  key={a.id}
                  left={
                    <Link href={`/p/${product.slug}/agents/${encodeURIComponent(a.id)}`} style={{ color: "var(--text2)", textDecoration: "none" }}>
                      {a.name || a.id}
                    </Link>
                  }
                  right={
                    <Link href={`/p/${product.slug}/agents/${encodeURIComponent(a.id)}`} style={{ color: "var(--accent)", textDecoration: "none" }}>
                      Configure
                    </Link>
                  }
                />
              ))}
            </div>
          )}
          <div style={{ marginTop: 8, paddingTop: 8, borderTop: "1px solid var(--border)" }}>
            <Link href={`/p/${product.slug}/agents`} style={{ fontSize: 12, color: "var(--accent)", textDecoration: "none" }}>
              All agents →
            </Link>
          </div>
        </Panel>

        <Panel title="Workspace files" count={files.length}>
          {files.length === 0 ? (
            <Empty>No files yet.</Empty>
          ) : (
            <div style={{ maxHeight: 200, overflowY: "auto" }}>
              {files.slice(0, 25).map((f) => (
                <Row key={f.path} left={f.path} right={`${Math.max(1, Math.round(f.size / 1024))} KB`} />
              ))}
            </div>
          )}
        </Panel>
      </div>
    </LivePage>
  );
}
