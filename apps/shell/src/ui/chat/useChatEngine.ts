"use client";

// The chat engine: everything a conversation does (history, sending, queueing, streaming, retry and
// self-heal, approvals and questions, uploads, model and effort) with no markup. ChatPanel draws it.

import { currentLocale, t } from "@/lib/i18n/translator";
import { t as st } from "@/lib/i18n/screens/chat";
import { uploadProblem, uploadRefusal } from "./upload-rules";
import * as React from "react";
import { watchGroupChat } from "@/lib/realtime";
import { mergeNewest } from "@/lib/group-refresh";
import type { ChatKind } from "@/lib/chat-kinds";
import { getRunStreamUrlOrNull, isTransientRunPollFailureStatus } from "@/lib/run-poll-recovery";
import { requiresManualRunFailureAction } from "@/lib/run-failure-policy";
import {
  ApiError, getMessages, getEarlierMessages, MESSAGE_PAGE, getStreamUrl, getApprovalResumeStatus, listApprovals, pollRun,
  getActiveRun, cancelRun, mergeActivitySteps, sendMessage, postUserMessage, uploadChatFiles, mentionRun, startSession,
  truncateMessagesFrom, getInterruptedRun, resolveInterruptedRun, getAgentRunTrace, promoteSessionIfHeartbeat, getProject,
  listAgentDefinitions, getShellManifest, submitAppToolResult,
  type AgentRun, type Message, type LiveRunStep, type PendingApproval, type InterruptedRun, type ChatUpload,
  type AgentDefinitionSummary, type SessionCredentials,
} from "@/lib/api";
import { replyInProjectChat, stopProjectReply } from "@/lib/api/shared-projects";
import { pendingAppToolCall, runAppToolCall } from "@/lib/app-tools";
import { getChatSessionId, storeChatSessionId, clearChatSessionId, getActiveRunId, storeActiveRunId, clearActiveRunId } from "@/lib/chatSession";
import { getPreferredModel, storePreferredModel, clearPreferredModel, getPreferredEffort, storePreferredEffort, getPreferredSpeed, storePreferredSpeed } from "@/lib/modelPreference";
import { DEFAULT_WORKING_MODEL, GLM_5_3_FLASH_MODEL, nativeReasoningForEffort, isValidEffortLevel, isSpeedLevel, type EffortLevel, type SpeedLevel } from "@naelao/billing-core";
import { compactSteps, publishLiveRun } from "@/lib/live-run-bus";
import { useModelCatalog } from "@/lib/model-catalog";
import { getBotModel, onBotModelChange, setBotModel } from "@/lib/bot-model";
import { userFacingErrorMessage } from "@/lib/user-facing-errors";
import { isTrustedDomInspectionMessage } from "@/lib/dom-inspector-message";
import { buildRunGoal, buildRunOptions, groupMentionOutcome, groupOnlyNotice, isSendBlocked, shouldPostToGroupOnly } from "@/lib/chat-send-plan";
import { RESUME_WINDOW_MS, nextResumeStep, parseRunStreamFrame, planDoneFrame, planMountedRun, shouldOpenRunStream } from "@/lib/chat-run-stream";
import { getSpaceUsage } from "@/lib/usage-api";
import { estimateRequestCreditsFromCatalog, recentAverageCreditsForModel, type UsageSummary } from "@/lib/usage-format";
import { BILLING_ERROR_CODES, POLL_INTERVAL_MS, STALL_TIMEOUT_MS, nextPollDeadline } from "@/lib/run-poll-progress";
import { applyAnswerDelta, resolveFinalAnswer } from "@/lib/stream-render";
import { afterFailure, autoResends, claim, isHeld, resumeStep, wasAnswered, type OutboxEntry } from "@/lib/outbox";
import { stepLabel } from "./steps";
import { rememberTemporaryChat, useTemporaryChat } from "./temporary-chat";
import { useOutbox } from "./useOutbox";
import { groupDelegations, hideReplyMarks } from "./message-helpers";

export interface PlanStep { label: string; state: "done" | "now" | "next" }
export interface InspectedElement { selector: string; tag: string; text: string }

export interface ChatEngineOptions {
  spaceId: string;
  session: SessionCredentials;
  /** Key of the per-tab cache that remembers the conversation; one per bot or #session. */
  sessionKey?: string;
  /** An existing conversation. Wins over the cache. */
  sessionId?: string | undefined;
  /** Sent once when the chat is ready. */
  initialMessage?: string | undefined;
  threadId?: string | undefined;
  projectId?: string | undefined;
  /** Several bots in one thread. */
  group?: { members: Array<{ agentId: string; botName: string; projectId: string; projectName: string }>; names: Record<string, string>; rootProjectId?: string } | undefined;
  chatKind?: ChatKind | null | undefined;
  mentionNames?: string[] | undefined;
  /** A project's chat: the server picks which bot answers. */
  sharedProject?: { id: string; hasBots: boolean } | undefined;
  /** Makes the thread this chat belongs to just before the first message, for a session that has none yet. */
  createThread?: ((firstWords: string) => Promise<string>) | undefined;
}

export function useChatEngine({
  spaceId, session, sessionKey = "home", sessionId, initialMessage, threadId, projectId, group, chatKind: threadChatKind, mentionNames, sharedProject, createThread,
}: ChatEngineOptions) {
  const [chatSessionId, setChatSessionId] = React.useState<string | null>(sessionId ?? null);
  const [messages, setMessages] = React.useState<Message[]>([]);
  // Read at call time (not captured in a callback's own closure, which can be stale by the time a
  // retry actually fires) by continueInterruptedRun / InterruptedRunCard's onContinued — see
  // resumeOriginRef's own comment for why this matters: a retry that succeeds should fold its
  // answer into the SAME bubble the earlier attempt for this exchange already produced, the way a
  // few extra tool calls after an approval already do, instead of every retry starting a new one.
  const messagesRef = React.useRef<Message[]>(messages);
  React.useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);
  // The last assistant message's own persisted run id, once messages have loaded — see the
  // Sub-agents panel's lastRunId prop for why this exists (lastRun itself is client-only state,
  // gone on reload).
  const latestPersistedRunId = React.useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m && m.role !== "user" && m.metadata?.run_id) return m.metadata.run_id;
    }
    return undefined;
  }, [messages]);
  const [isLoading, setIsLoading] = React.useState(false);
  // 11.G14: the composer's words and every message on its way out are kept on this device.
  const outbox = useOutbox({ spaceId, endUserId: session.endUserId, sessionKey, sessionId: chatSessionId });
  const { input, setInput } = outbox;
  // D22.W5: streaming deltas stay silent; only a completed reply is announced (polite status region).
  const [replyAnnouncement, setReplyAnnouncement] = React.useState("");
  const wasLoadingRef = React.useRef(false);
  React.useEffect(() => {
    if (wasLoadingRef.current && !isLoading) setReplyAnnouncement(st("chat.reply.ready"));
    wasLoadingRef.current = isLoading;
  }, [isLoading]);
  const [stopping, setStopping] = React.useState(false);
  const [projectQueued, setProjectQueued] = React.useState(false);
  // The Project message now being answered, so Stop can name it; `stopped` marks that the person ended it.
  const projectAskRef = React.useRef<{ text: string; stopped: boolean } | null>(null);
  const [streamingContent, setStreamingContent] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  // A billing-gate failure (insufficient_credits / subscription_inactive / quota_exceeded /
  // infra_quota_exceeded) — rendered as UpgradeDialog instead of `error`'s bare banner, since
  // there's a real purchase/upgrade action to offer rather than just something to read.
  const [billingWall, setBillingWall] = React.useState<{ code: string; message: string } | null>(null);
  // A transient network/gateway hiccup being retried, live — Claude Code CLI's own "retrying…
  // (attempt x/10)" style, so a blip that clears itself a second later never has to read as an
  // outright failure the user must retype their message over. Cleared the moment a call succeeds
  // or the retry budget is genuinely exhausted (at which point `error` takes over instead).
  const [retryStatus, setRetryStatus] = React.useState<{ attempt: number; max: number } | null>(null);
  // Self-healing, Claude-Code-/goal-style: most run failures don't need a person — the agent gets
  // to try fixing its own mistake (a bad tool call, running out of steps) immediately, and a
  // provider quota/rate-limit clears on its own so it's worth a few backed-off retries before
  // bothering anyone. Only a genuinely human-shaped failure (a spend cap, an unreachable model, a
  // real approval) still shows the manual InterruptedRunCard — see refreshInterrupted below for
  // the actual decision, which reads the server's own classifyFailure verdict per interrupted run.
  const [selfHealStatus, setSelfHealStatus] = React.useState<{ mode: "fixing" | "waiting"; attempt: number; max: number } | null>(null);
  const autoHealAttemptsRef = React.useRef(0);
  const quotaRetryAttemptsRef = React.useRef(0);
  const selfHealTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  // attachToRun itself needs streamRun (defined further down), and refreshInterrupted (defined
  // further UP, since pollUntilDone/streamRun both call it) needs to invoke a continuation via
  // attachToRun — a genuine mutual dependency a plain closure can't satisfy in declaration order.
  // A ref breaks the cycle: it's assigned fresh every render right after attachToRun is defined,
  // so by the time continueInterruptedRun actually RUNS (never during the initial render), it's
  // always pointing at the current one.
  const attachToRunRef = React.useRef<(sid: string, runId: string) => void>(() => {});
  const [initializing, setInitializing] = React.useState(true);
  const [lastRun, setLastRun] = React.useState<AgentRun | null>(null);
  const { catalog: planCatalog } = useModelCatalog(session, spaceId);
  // Model switcher (Claude-Code-style per-session model + capability config) — a client-side
  // preference (modelPreference.ts), NOT the business's own stored default (that's
  // updateModelConfig/the Dashboard tab). Lazily read from localStorage so it survives reloads;
  // falls back to the platform default the very first time this space is ever opened.
  const [selectedModel, setSelectedModel] = React.useState<string>(() => (projectId ? null : getPreferredModel(spaceId)) ?? DEFAULT_WORKING_MODEL);
  const [recentUsage, setRecentUsage] = React.useState<UsageSummary | null>(null);
  React.useEffect(() => {
    let cancelled = false;
    getSpaceUsage(spaceId, session, "30d").then((usage) => { if (!cancelled) setRecentUsage(usage); })
      .catch(() => { if (!cancelled) setRecentUsage(null); });
    return () => { cancelled = true; };
  }, [spaceId, session]);
  const recentModelAverageCredits = recentUsage ? recentAverageCreditsForModel(recentUsage, selectedModel) : null;
  const selectedCatalogPrice = !planCatalog?.catalog_stale ? planCatalog?.models.find((entry) => entry.model === selectedModel) : undefined;
  const estimatedRequestCredits = selectedCatalogPrice?.inUsdPer1M !== null && selectedCatalogPrice?.outUsdPer1M !== null
    && selectedCatalogPrice?.inUsdPer1M !== undefined && selectedCatalogPrice?.outUsdPer1M !== undefined
    ? estimateRequestCreditsFromCatalog(input.length, selectedCatalogPrice.inUsdPer1M, selectedCatalogPrice.outUsdPer1M) : null;
  // Whether the person has actually PICKED a model for this space, as opposed to the placeholder
  // above. This distinction is load-bearing: the run request used to send `selectedModel`
  // unconditionally, and /agent/run treats an explicit model as an override of the business's own
  // configured one — so a browser with no stored preference silently forced every chat onto
  // DEFAULT_WORKING_MODEL and the model a builder had configured was never used. (On a deployment
  // whose default model is out of quota, that alone makes chat fail while a request that simply
  // omits the field succeeds.) Only a real choice is sent.
  const [modelIsExplicit, setModelIsExplicit] = React.useState<boolean>(() => !projectId && getPreferredModel(spaceId) !== null);
  // What a run will really use, for DISPLAY only and never sent as an override: the bot's own model
  // (set by its owner, kept on the server), else the Space's configured one.
  React.useEffect(() => {
    if (!projectId && getPreferredModel(spaceId) !== null) return; // an explicit choice wins over the default
    let cancelled = false;
    const show = (model: string) => {
      setSelectedModel(model);
      const stored = getPreferredEffort(spaceId, model);
      setSelectedEffort(stored && isValidEffortLevel(model, stored) ? (stored as EffortLevel) : "low");
    };
    const load = async () => {
      const own = projectId ? await getBotModel(spaceId, projectId, session).catch(() => null) : null;
      // A Space with no configured model runs the free-plan default (GLM 5.3 Flash on Naelao's
      // connection), so show that rather than the legacy placeholder.
      const model = own ?? (await getShellManifest(spaceId, session)).model ?? GLM_5_3_FLASH_MODEL;
      if (!cancelled && (projectId || !getPreferredModel(spaceId))) show(model);
    };
    const reload = () => void load().catch(() => { /* keep the placeholder — display only, never blocks sending */ });
    reload();
    const stop = onBotModelChange((botId) => { if (botId === projectId) reload(); });
    return () => { cancelled = true; stop(); };
  }, [spaceId, session, projectId]);
  // A saved choice that can no longer be used moves to the default, and the person is told why.
  const [replacedModel, setReplacedModel] = React.useState<string | null>(null);
  const [replacedByPlan, setReplacedByPlan] = React.useState(false);
  React.useEffect(() => {
    // Moving down to Free leaves a saved model outside the plan's list; only that list is free of charge there.
    const outsidePlan = planCatalog?.plan_tier === "free" && selectedModel.startsWith("openrouter/") && !planCatalog.plan_models.some((one) => one.model === selectedModel);
    if (!planCatalog || !(outsidePlan || planCatalog.unavailable_models?.includes(selectedModel))) return;
    setReplacedByPlan(!planCatalog.unavailable_models?.includes(selectedModel));
    setReplacedModel(selectedModel);
    if (!projectId) { clearPreferredModel(spaceId); setModelIsExplicit(false); }
    setSelectedModel(planCatalog.default_model);
  }, [planCatalog, selectedModel, spaceId, projectId]);
  // Effort supersedes a directly-chosen reasoning level as the thing a person actually sets — the
  // model's own native reasoning param (selectedReasoningLevel below) is DERIVED from it, never
  // picked independently, so the two can never disagree. Defaults to "low": every model offers it,
  // and it's the safest default for someone who hasn't thought about escalation cost yet — see
  // effort.ts's own EFFORT_DESCRIPTIONS for what each level actually does.
  const [selectedEffort, setSelectedEffort] = React.useState<EffortLevel>(() => {
    const model = (projectId ? null : getPreferredModel(spaceId)) ?? DEFAULT_WORKING_MODEL;
    const stored = getPreferredEffort(spaceId, model);
    return stored && isValidEffortLevel(model, stored) ? (stored as EffortLevel) : "low";
  });
  const selectedReasoningLevel = React.useMemo(
    () => nativeReasoningForEffort(selectedModel, selectedEffort),
    [selectedModel, selectedEffort]
  );
  const handleModelChange = React.useCallback(
    (model: string) => {
      setSelectedModel(model);
      if (projectId) {
        const before = selectedModel;
        void setBotModel(spaceId, projectId, model, session).catch((err) => {
          setSelectedModel(before);
          setError(userFacingErrorMessage(err, undefined, t("model.notChanged")));
        });
      } else {
        setModelIsExplicit(true);
        storePreferredModel(spaceId, model);
      }
      // A level stored for the PREVIOUS model may not exist on the new one's own ladder (a model
      // switch can shrink the ladder, e.g. from gpt-oss's 4 levels down to llama-3.3's 2) —
      // re-validate rather than carry over blindly.
      const stored = getPreferredEffort(spaceId, model);
      setSelectedEffort(stored && isValidEffortLevel(model, stored) ? (stored as EffortLevel) : "low");
    },
    [spaceId, session, projectId, selectedModel]
  );
  const handleEffortChange = React.useCallback(
    (effort: EffortLevel) => {
      setSelectedEffort(effort);
      storePreferredEffort(spaceId, selectedModel, effort);
    },
    [spaceId, selectedModel]
  );
  const [selectedSpeed, setSelectedSpeed] = React.useState<SpeedLevel>(() => {
    const stored = getPreferredSpeed(spaceId);
    return isSpeedLevel(stored) ? stored : "standard";
  });
  const handleSpeedChange = React.useCallback(
    (speed: SpeedLevel) => {
      setSelectedSpeed(speed);
      storePreferredSpeed(spaceId, speed);
    },
    [spaceId]
  );
  // A project can select among user-configured workers bound to that project.
  const [agentOptions, setAgentOptions] = React.useState<Array<{ id: string; name: string }>>([]);
  const [selectedAgentId, setSelectedAgentId] = React.useState<string | null>(null);
  // Transient feedback for the input bar's Upload button and the agent-template add action — not
  // an error, just a small "added/failed" confirmation that fades after a few seconds. Declared
  // here (rather than down by liveActivity, where it used to live) because handleAddAgentTemplate
  // below needs it in scope.
  const [uploadNotice, setUploadNotice] = React.useState<string | null>(null);
  const [temporary, setTemporary] = useTemporaryChat(chatSessionId);
  // A soft, non-error notice for "this run is still going in the background" — shown when the
  // foreground poll stalls out on a durable run that hasn't failed, so the user isn't told a red
  // "timed out" for work that is actually still happening. Cleared on the next send.
  const [backgroundNotice, setBackgroundNotice] = React.useState<string | null>(null);

  const refreshAgentBindings = React.useCallback(async () => {
    if (!projectId) return;
    const [project, defs] = await Promise.all([
      getProject(spaceId, projectId, session),
      listAgentDefinitions(spaceId, session),
    ]);
    const allowedIds = project.allowed_agent_ids?.length ? project.allowed_agent_ids : (project.default_agent_id ? [project.default_agent_id] : []);
    if (allowedIds.length === 0) {
      setAgentOptions([{ id: "", name: st("chat.run.spaceAssistant") }]);
      setSelectedAgentId(null);
      return;
    }
    const nameById = new Map(defs.map((d: AgentDefinitionSummary) => [d.id.includes(":") ? d.id.slice(d.id.indexOf(":") + 1) : d.id, d.name ?? d.id]));
    setAgentOptions(allowedIds.map((id) => ({ id, name: nameById.get(id) ?? id })));
    setSelectedAgentId(project.default_agent_id ?? allowedIds[0] ?? null);
  }, [projectId, spaceId, session]);

  React.useEffect(() => {
    if (!projectId) { setAgentOptions([]); setSelectedAgentId(null); return; }
    let cancelled = false;
    refreshAgentBindings().catch(() => {
      if (!cancelled) { setAgentOptions([]); setSelectedAgentId(null); }
    });
    return () => { cancelled = true; };
  }, [projectId, refreshAgentBindings]);
  // The in-flight run's "currently doing X" trail (script-engine/loop.ts's TraceStep, live via
  // NaelaoAgentDO's in-memory progress map) — reset per send, attached to the completed message
  // once the run resolves so the tool-call/thinking summary stays visible under that turn.
  const [liveActivity, setLiveActivity] = React.useState<LiveRunStep[]>([]);
  // Live plan UI (LP3): mirror this run's steps into the shell sidebar under the bot's row.
  React.useEffect(() => {
    if (!projectId) return;
    const lastIndex = liveActivity.length - 1;
    const steps = compactSteps(liveActivity.filter(step => !step.partial).map((step, index) => stepLabel(step, isLoading && index === lastIndex)));
    publishLiveRun({ botId: projectId, threadId, running: isLoading, steps });
  }, [projectId, threadId, isLoading, liveActivity]);
  React.useEffect(() => () => { if (projectId) publishLiveRun({ botId: projectId, threadId, running: false }); }, [projectId, threadId]);
  const planSteps = React.useMemo<PlanStep[]>(() => {
    if (!isLoading) return [];
    const lastIndex = liveActivity.length - 1;
    const labels = compactSteps(liveActivity.filter(step => !step.partial).map((step, index) => stepLabel(step, index === lastIndex)));
    return labels.map((label, index) => ({ label, state: index === labels.length - 1 ? "now" : "done" }));
  }, [isLoading, liveActivity]);
  // Real, previously-reported bug: a message's own pendingApproval/deferredApprovals are CLIENT-
  // ONLY (never persisted — see Message's own doc), attached only during the exact live poll/SSE
  // session that watched a run reach a gate. Navigate away, reload, or approve from the separate
  // /approvals page instead of this card, and the chat surface never learns anything happened —
  // the approval genuinely exists (HITLApprovalDO/suspended_runs has it) but nothing here shows
  // it. This periodically re-derives THIS session's still-open approvals from the durable,
  // space-wide list (filtered client-side by session_id — HITLApprovalDO's own GET /requests
  // doesn't filter server-side by session, so the filtering has to happen here) and renders them
  // as a persistent block near the composer, independent of which tab/page opened or resolves
  // them.
  const [sessionApprovals, setSessionApprovals] = React.useState<PendingApproval[]>([]);
  // Approvals this tab saw open and then saw disappear from the open list: answered elsewhere (the
  // "Waiting on you" block, the inbox, another device). A message's own card for one of these is
  // stale and must not keep offering Approve, which only fails with "already resolved".
  const seenOpenApprovalIds = React.useRef(new Set<string>());
  const [resolvedApprovalIds, setResolvedApprovalIds] = React.useState<Set<string>>(() => new Set());
  const sseRef = React.useRef<EventSource | null>(null);
  const pollTimerRef = React.useRef<ReturnType<typeof setInterval> | null>(null);
  const pollDeadlineRef = React.useRef(0);
  // Bug fix: send() mints a session and calls streamRun for the run it just started, but setting
  // chatSessionId to a NEW value also re-fires the "reattach to an in-flight run on mount" effect
  // below (its deps include chatSessionId) — and by then storeActiveRunId has already run, so that
  // effect sees the SAME run as "already in flight" and opens a SECOND EventSource for it. Two
  // independent SSE connections each append their own completed-answer bubble on "done", which is
  // exactly the double/triple-reply bug. This ref is the single gate: whichever call site reaches
  // a given runId first wins, and every other attempt for that same runId is a no-op.
  const attachedRunIdRef = React.useRef<string | null>(null);
  // Bumped when the current stream or poll is replaced, so an answer it was still waiting for is ignored.
  const followRef = React.useRef(0);
  // The standing "this didn't finish — continue?" offer for this thread. Server-backed, so it is
  // still here after a refresh: the offer is the only way to pick the work back up without
  // redoing side effects that already happened. Only shown for a failure kind that genuinely
  // needs a human (see refreshInterrupted below) — everything else self-heals first.
  const [interrupted, setInterrupted] = React.useState<InterruptedRun | null>(null);

  // The trailing message in this exchange, if it's an assistant reply this run's continuation
  // should fold into — undefined when the exchange has produced no bubble yet (the failed run
  // never reached finalizeAnswer) or when a NEWER user message already followed it (a stale
  // exchange a late-arriving retry must not silently attach itself onto).
  const originMessageIdForRetry = React.useCallback((): string | undefined => {
    const list = messagesRef.current;
    const last = list[list.length - 1];
    return last?.role === "assistant" ? last.id : undefined;
  }, []);

  // Re-enters the SAME run (its ledger key, so already-completed actions short-circuit rather
  // than repeat) — the shared machinery behind both the manual "Continue" button and every
  // self-heal attempt below.
  const continueInterruptedRun = React.useCallback(
    async (sid: string, runId: string) => {
      try {
        const res = await resolveInterruptedRun(spaceId, sid, runId, "continue", session);
        setSelfHealStatus(null);
        if (res.run_id) {
          setError(null);
          setBillingWall(null);
          setIsLoading(true);
          const originId = originMessageIdForRetry();
          if (originId) resumeOriginRef.current.set(res.run_id, originId);
          storeActiveRunId(spaceId, res.run_id, sessionKey);
          attachToRunRef.current(sid, res.run_id);
        }
        // else: the server declined to start a continuation (already handled elsewhere) — there's
        // nothing to attach to, so just stop pretending we're fixing it.
      } catch (err) {
        // The continue CALL itself failed (network, etc.) — distinct from the resulting run
        // failing again, which the run's own poll/stream loop already re-offers via
        // refreshInterrupted. The standing offer is still open server-side either way, so this
        // isn't lost — just surfaced plainly instead of retried silently forever.
        setSelfHealStatus(null);
        setError(userFacingErrorMessage(err, undefined, t("run.continueFailed")));
      }
    },
    [spaceId, session, sessionKey]
  );

  // Most failures don't need a person: an agent-fixable mistake (a bad tool call, running out of
  // steps) gets retried immediately, a provider quota/rate-limit gets a few backed-off retries
  // since it clears on its own, and only a genuinely human-shaped failure (a spend cap, an
  // unreachable model, a real pending approval) falls through to the manual InterruptedRunCard.
  // Bounded on both paths so a goal that's actually unrecoverable still hands back to the person
  // instead of retrying forever.
  // "user_cancelled": a run stopped by the person themselves must never be retried on their
  // behalf — self-healing exists to fix the AGENT's own mistakes, not to override a deliberate
  // stop the moment they refresh the page.
  // The loop's own cancellation exit (script-engine/loop.ts) writes this exact string as the
  // run's error — matched here so the generic error banner doesn't duplicate the InterruptedRunCard
  // that refreshInterrupted is about to show for the same event; the card already says it, with a
  // Continue button attached, which a plain red error line cannot offer.
  const isUserStoppedError = React.useCallback((text: string | undefined) => !!text && text.startsWith("Stopped by you"), []);
  const MAX_AUTO_HEAL_ATTEMPTS = 3;
  const MAX_QUOTA_RETRY_ATTEMPTS = 4;
  const QUOTA_RETRY_DELAYS_MS = [5000, 15000, 30000, 60000];

  // Passive, mount-safe check: does a durable interrupted run exist for this session? Shows the
  // dialog if so, but NEVER starts a retry timer. This is deliberately the ONLY thing a
  // mount/reload is allowed to do — see handleLiveFailure below for the full auto-heal/quota-retry
  // chain, which must only ever be entered reactively, from an actual failure THIS tab just
  // watched happen. Without this split, mounting after a reload (or after the user deliberately
  // stopped a retry — see handleStop's "waiting" branch) would re-arm a fresh budget and fire a
  // brand-new round of automatic retries the person never asked for and may have already declined.
  const checkInterruptedRun = React.useCallback(
    async (sid: string) => {
      if (!session) return;
      let got: InterruptedRun | null;
      try {
        got = await getInterruptedRun(spaceId, sid, session);
      } catch {
        // Leave whatever is already shown. Clearing it on a transient read failure would tell the
        // user there is nothing to continue, which is the one wrong answer here.
        return;
      }
      if (!got) {
        setInterrupted(null);
        setSelfHealStatus(null);
        return;
      }
      // Purely a display decision — never touches the retry budget refs, never schedules a timer.
      setSelfHealStatus(null);
      setInterrupted(got);
    },
    [spaceId, session]
  );

  // The full self-heal chain: classify → auto-heal immediately, or back off and retry, or (once
  // exhausted) fall back to the manual card. Called ONLY from the live poll/stream failure
  // branches below — i.e. only reachable while this exact tab just watched a run fail in real
  // time. A page reload never reaches this function; see checkInterruptedRun above for what a
  // mount does instead.
  const handleLiveFailure = React.useCallback(
    async (sid: string) => {
      if (!session) return;
      let got: InterruptedRun | null;
      try {
        got = await getInterruptedRun(spaceId, sid, session);
      } catch {
        return;
      }
      if (!got) {
        setInterrupted(null);
        setSelfHealStatus(null);
        autoHealAttemptsRef.current = 0;
        quotaRetryAttemptsRef.current = 0;
        return;
      }
      const kind = got.failure_kind ?? "unknown";
      if (requiresManualRunFailureAction(kind)) {
        setSelfHealStatus(null);
        setInterrupted(got);
        return;
      }
      if (got.clears_on_its_own) {
        if (quotaRetryAttemptsRef.current >= MAX_QUOTA_RETRY_ATTEMPTS) {
          // Retried enough times — hand it back rather than waiting forever on a window that
          // hasn't reopened yet.
          setSelfHealStatus(null);
          setInterrupted(got);
          return;
        }
        const attempt = quotaRetryAttemptsRef.current + 1;
        quotaRetryAttemptsRef.current = attempt;
        const delayMs = QUOTA_RETRY_DELAYS_MS[Math.min(attempt - 1, QUOTA_RETRY_DELAYS_MS.length - 1)];
        setInterrupted(null);
        setSelfHealStatus({ mode: "waiting", attempt, max: MAX_QUOTA_RETRY_ATTEMPTS });
        if (selfHealTimerRef.current) clearTimeout(selfHealTimerRef.current);
        const runId = got.run_id;
        selfHealTimerRef.current = setTimeout(() => { void continueInterruptedRun(sid, runId); }, delayMs);
        return;
      }
      // Agent-fixable: context_overflow / step_exhaustion / tool_error / unknown. Retry now — the
      // continuation carries the checkpoint forward, so the model gets to see what it already
      // tried rather than repeating the exact same mistake blind.
      if (autoHealAttemptsRef.current >= MAX_AUTO_HEAL_ATTEMPTS) {
        setSelfHealStatus(null);
        setInterrupted(got);
        return;
      }
      autoHealAttemptsRef.current += 1;
      setInterrupted(null);
      setSelfHealStatus({ mode: "fixing", attempt: autoHealAttemptsRef.current, max: MAX_AUTO_HEAL_ATTEMPTS });
      void continueInterruptedRun(sid, got.run_id);
    },
    [spaceId, session, continueInterruptedRun]
  );

  /** Ends a pending retry the person stopped before it fired — clears the backoff timer, stops the
   *  budget from advancing further, and shows the interrupted-run dialog immediately with a
   *  distinguishing message, instead of silently no-op'ing (there is no server-side run to cancel
   *  during the wait — the run that failed already terminated; this is purely ending the client's
   *  own retry loop). */
  const stopPendingRetry = React.useCallback(
    (sid: string) => {
      if (selfHealTimerRef.current) {
        clearTimeout(selfHealTimerRef.current);
        selfHealTimerRef.current = null;
      }
      // Exhaust both budgets so neither handleLiveFailure nor a future mount can re-arm a retry for
      // this same interruption.
      autoHealAttemptsRef.current = MAX_AUTO_HEAL_ATTEMPTS;
      quotaRetryAttemptsRef.current = MAX_QUOTA_RETRY_ATTEMPTS;
      setSelfHealStatus(null);
      setInterrupted((prev) =>
        prev ? { ...prev, failure_kind: "user_cancelled", reason: t("run.stoppedByYou") } : prev
      );
      if (!interrupted) {
        // Nothing was in local state yet (e.g. the very first waiting cycle) — fetch the real
        // record so the card has real context instead of nothing to show.
        void getInterruptedRun(spaceId, sid, session)
          .then((got) => {
            if (got) setInterrupted({ ...got, failure_kind: "user_cancelled", reason: t("run.stoppedByYou") });
          })
          .catch(() => {});
      }
    },
    [interrupted, spaceId, session]
  );

  // A manual Continue/Dismiss from the card itself, or landing on a fresh thread/session, resets
  // the self-heal budget — a new attempt at the SAME failure shouldn't inherit an exhausted
  // counter from a previous, unrelated one.
  const resetSelfHealBudget = React.useCallback(() => {
    autoHealAttemptsRef.current = 0;
    quotaRetryAttemptsRef.current = 0;
    if (selfHealTimerRef.current) { clearTimeout(selfHealTimerRef.current); selfHealTimerRef.current = null; }
  }, []);
  React.useEffect(() => {
    resetSelfHealBudget();
    return () => { if (selfHealTimerRef.current) clearTimeout(selfHealTimerRef.current); };
  }, [chatSessionId, resetSelfHealBudget]);
  // Maps a resumed-run's own id (handleResumeRun mints a fresh one) back to the message that held
  // the approval it continues — set by watchForResume once the continuation actually starts, read
  // by finalizeAnswer so that run's eventual answer is folded INTO that same bubble instead of
  // appearing as a brand new one, closer to how Claude keeps one long message going across a
  // mid-turn permission prompt.
  const resumeOriginRef = React.useRef<Map<string, string>>(new Map());

  // Like Claude's own "new chat" — no session is minted just from landing here. A cached session
  // id (an earlier message already sent in this browser tab) resumes its history; otherwise the
  // composer sits empty and ready, and a session is only created lazily in handleSubmit on the
  // first actual send. This also means Home/a fresh thread never writes a session row purely from
  // being opened — matching the "nothing gets created until the user actually does something"
  // rule the business-first gating in the shell layout depends on.
  React.useEffect(() => {
    let cancelled = false;
    async function init() {
      setInitializing(true);
      setError(null);
      setBillingWall(null);
      try {
        const sid = sessionId ?? getChatSessionId(spaceId, sessionKey);
        if (!sid) {
          if (!cancelled) {
            setChatSessionId(null);
            setMessages([]);
          }
          return;
        }
        try {
          const existing = await getMessages(spaceId, sid, session);
          if (!cancelled) {
            setChatSessionId(sid);
            setMessages(existing);
          }
        } catch (err) {
          // A stale/invalid cached id (e.g. from a previous bug, or the session genuinely aged
          // out) — drop it and land empty rather than surface a raw error; the next send mints a
          // fresh one exactly like the first-ever visit would.
          if (err instanceof ApiError && err.status === 404 && !sessionId) {
            clearChatSessionId(spaceId, sessionKey);
            if (!cancelled) {
              setChatSessionId(null);
              setMessages([]);
            }
          } else {
            throw err;
          }
        }
      } catch (err) {
        if (!cancelled) setError(userFacingErrorMessage(err, undefined, t("connect.failed")));
      } finally {
        if (!cancelled) setInitializing(false);
      }
    }
    void init();
    return () => {
      cancelled = true;
    };
  }, [spaceId, sessionKey, session, sessionId]);

  React.useEffect(() => {
    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
      sseRef.current?.close();
    };
  }, []);

  const stopPolling = React.useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const closeSSE = React.useCallback(() => {
    sseRef.current?.close();
    sseRef.current = null;
  }, []);

  const dropFollower = React.useCallback(() => {
    followRef.current += 1;
    attachedRunIdRef.current = null;
    closeSSE();
    stopPolling();
  }, [closeSSE, stopPolling]);

  // Shared by pollUntilDone and streamRun's "done" handling: when this runId is a resume
  // continuation (resumeOriginRef has an entry for it), fold the answer into the ORIGINAL
  // message's bubble instead of pushing a new row — one long message across an approval, the way
  // Claude keeps a single turn going across a mid-turn permission prompt. Any other run (the
  // ordinary case) appends a new message exactly as before.
  // Set below, once attachToRun exists: runs an app tool the bot called and resumes the run with its result.
  const runPendingAppToolRef = React.useRef<(messageId: string, pending: AgentRun["pending_question"]) => void>(() => undefined);
  const finalizeAnswer = React.useCallback(
    (
      runId: string,
      answerText: string,
      activitySteps: LiveRunStep[],
      pendingApproval?: AgentRun["pending_approval"],
      pendingQuestion?: AgentRun["pending_question"],
      deferredApprovals?: AgentRun["deferred_approvals"],
      // What the viewer already watched stream in, so the finalized bubble picks up where the
      // live one left off instead of re-typing it (see Message.revealedPrefix).
      alreadyShown?: string
    ) => {
      const continuationOf = resumeOriginRef.current.get(runId);
      if (continuationOf) {
        resumeOriginRef.current.delete(runId);
        setMessages((prev) =>
          prev.map((m) => {
            if (m.id !== continuationOf) return m;
            return {
              ...m,
              content: m.content ? `${m.content}\n\n${answerText}` : answerText,
              ...(activitySteps.length > 0 ? { activity: [...(m.activity ?? []), ...activitySteps] } : {}),
              // A continuation appends to an existing bubble, so what's "already shown" is that
              // whole bubble plus the separator this branch adds — otherwise the seed wouldn't be
              // a prefix of the new text and the reveal would restart the entire message.
              ...(alreadyShown
                ? { revealedPrefix: m.content ? `${m.content}\n\n${alreadyShown}` : alreadyShown }
                : {}),
              ...(pendingApproval ? { pendingApproval } : {}),
              ...(pendingQuestion ? { pendingQuestion } : {}),
              ...(deferredApprovals?.length ? { deferredApprovals: [...(m.deferredApprovals ?? []), ...deferredApprovals] } : {}),
            };
          })
        );
        if (pendingQuestion?.app_tool) runPendingAppToolRef.current(continuationOf, pendingQuestion);
        return;
      }
      const newMessageId = `msg_${Date.now()}`;
      if (pendingQuestion?.app_tool) runPendingAppToolRef.current(newMessageId, pendingQuestion);
      setMessages((prev) => [
        ...prev,
        {
          id: newMessageId, role: "assistant", content: answerText,
          created_at: new Date().toISOString(),
          justArrived: true,
          ...(alreadyShown ? { revealedPrefix: alreadyShown } : {}),
          ...(activitySteps.length > 0 ? { activity: activitySteps } : {}),
          ...(pendingApproval ? { pendingApproval } : {}),
          ...(pendingQuestion ? { pendingQuestion } : {}),
          ...(deferredApprovals?.length ? { deferredApprovals } : {}),
        },
      ]);
    },
    []
  );

  const pollUntilDone = React.useCallback(
    (sid: string, runId: string, alreadyStreamed = "") => {
      // The DO's own /runs/:runId response carries the FULL live-progress list every tick (not a
      // delta, unlike the SSE endpoint's own "activity" events) — so each tick just replaces the
      // local copy with whatever's current, and the last one read is what gets attached to the
      // completed message below.
      let latestActivity: LiveRunStep[] = [];
      // The last partial answer actually rendered on screen, so the finalized bubble can pick up
      // the reveal where the live one left off rather than re-typing it (Message.revealedPrefix).
      let lastStreamed = alreadyStreamed;
      // Bug fix: setInterval does NOT wait for a previous async callback to finish before firing
      // the next one. If a single pollRun round-trip ever takes longer than POLL_INTERVAL_MS (a
      // slow network tick, a GC pause, a burst of load), two or more overlapping callbacks each
      // independently see the SAME terminal status and each independently append their own
      // completed-message row — which is exactly the reported "same reply 2-3-4 times" bug (and,
      // since every duplicate carries the same pendingApproval/deferredApprovals, the same
      // approval card too). `settled` is the single gate: only the FIRST tick to observe a
      // terminal status is allowed to finalize; every later overlapping tick is a no-op.
      let settled = false;
      const following = followRef.current;
      // A retry sequence inside one tick's pollRun call can genuinely outlast POLL_INTERVAL_MS
      // (see apiFetch's own backoff) — without this, a struggling backend would get a NEW,
      // independently-retrying poll call layered on every 1.5s on top of the ones still winding
      // down, compounding load on exactly the thing that's already having trouble.
      let inFlight = false;
      // The progress signature and stall deadline policy live in @/lib/run-poll-progress.
      let lastProgressSig = "";
      pollDeadlineRef.current = Date.now() + STALL_TIMEOUT_MS;
      const watchStartedAt = Date.now();
      pollTimerRef.current = setInterval(async () => {
        if (settled || inFlight) return;
        if (Date.now() > pollDeadlineRef.current) {
          if (settled) return;
          settled = true;
          stopPolling();
          setIsLoading(false);
          setStreamingContent("");
          setRetryStatus(null);
          // The run never reached a terminal state within the stall window — but it is durable and
          // keeps running server-side, so DON'T declare a hard failure or drop the active-run id.
          // Leaving storeActiveRunId in place lets the reattach-on-mount effect pick it back up on
          // the next reload/interaction (item 119's durable-run machinery). A soft, gray notice
          // instead of a red error, since nothing has actually gone wrong.
          setBackgroundNotice(t("run.background"));
          return;
        }
        inFlight = true;
        try {
          const run = await pollRun(spaceId, sid, runId, session, (attempt, max) => setRetryStatus({ attempt, max }));
          if (settled || following !== followRef.current) return;
          setRetryStatus(null);
          setLastRun(run);
          if (run.live_steps) {
            latestActivity = run.live_steps;
            setLiveActivity(latestActivity);
          }
          if (run.status === "running") {
            // partial_answer is the reply as the model is writing it; final_answer only exists
            // once the run has finished, so on a live tick the partial is the real signal.
            const growing = run.partial_answer ?? run.final_answer;
            if (growing) {
              lastStreamed = growing;
              setStreamingContent(growing);
            }
            // Genuine progress (a new step, or the reply growing) resets the stall deadline, so a
            // legitimately long multi-step run is never told it timed out.
            const next = nextPollDeadline({ now: Date.now(), watchStartedAt, currentDeadline: pollDeadlineRef.current, previousSignature: lastProgressSig, run });
            pollDeadlineRef.current = next.deadline;
            lastProgressSig = next.signature;
            return;
          }
          settled = true;
          stopPolling();
          setStopping(false);
          setStreamingContent("");
          setIsLoading(false);
          setLiveActivity([]);
          clearActiveRunId(spaceId, sessionKey);
          // awaiting_approval is grouped with completed on purpose: both have something real to
          // say. Without it this status matched no branch at all, so the reply simply vanished —
          // the user saw the spinner stop and nothing appear, with no way to know the agent was
          // waiting on them.
          if ((run.status === "completed" || run.status === "awaiting_approval") && run.final_answer) {
            finalizeAnswer(runId, run.final_answer, latestActivity, run.pending_approval, run.pending_question, run.deferred_approvals, lastStreamed);
          } else if (run.status === "failed" || run.status === "cancelled") {
            if (!isUserStoppedError(run.error)) {
              if (run.error_code && BILLING_ERROR_CODES.has(run.error_code)) {
                setBillingWall({ code: run.error_code, message: (currentLocale() === "en" ? run.error : null) ?? t("run.limit") });
              } else {
                setError(userFacingErrorMessage(run.error, run.error_code, t("run.failed")));
              }
            }
            // The run left a checkpoint; show the offer to continue it rather than only an error
            // the user can do nothing with except retype their request. This is a LIVE failure
            // this tab just watched happen — the full self-heal chain applies (unlike a mount).
            void handleLiveFailure(sid);
            // A run can fail on something UNRELATED while still carrying a real, still-open
            // approval it parked earlier — that approval must not vanish along with the error
            // banner, since it's a completely separate, still-actionable thing.
            if (run.deferred_approvals?.length) {
              const deferred = run.deferred_approvals;
              setMessages((prev) => [
                ...prev,
                {
                  id: `msg_${Date.now()}`, role: "assistant",
                  content: t("run.approvalFirst"),
                  created_at: new Date().toISOString(),
                  deferredApprovals: deferred,
                },
              ]);
            }
          }
        } catch (err) {
          if (!settled && following === followRef.current) {
            settled = true;
            stopPolling();
            setIsLoading(false);
            setLiveActivity([]);
            setRetryStatus(null);
            if (err instanceof ApiError && isTransientRunPollFailureStatus(err.status)) {
              // The durable run may still be executing even though this tab could not read its
              // status after bounded retries. Keep its id so the mount-time reattach path can
              // recover it after the service returns; dropping it would strand a successful run
              // behind a generic error and make a user repeat work that may already have run.
              setBackgroundNotice(t("run.unconfirmed"));
            } else {
              setStreamingContent("");
              clearActiveRunId(spaceId, sessionKey);
              setError(userFacingErrorMessage(err, undefined, t("run.pollFailed")));
            }
          }
        } finally {
          inFlight = false;
        }
      }, POLL_INTERVAL_MS);
    },
    [spaceId, session, stopPolling, finalizeAnswer, handleLiveFailure, isUserStoppedError]
  );

  const streamRun = React.useCallback(
    // F-17: this must be async — it awaits getStreamUrl (which mints a short-lived stream ticket
    // rather than putting the raw nps_ session token in the EventSource URL). Callers fire it and
    // don't await (starting a stream is fire-and-forget), so the Promise return is intentional.
    async (sid: string, runId: string) => {
      if (typeof EventSource === "undefined") {
        pollUntilDone(sid, runId);
        return;
      }
      const following = followRef.current;
      const url = await getRunStreamUrlOrNull(() => getStreamUrl(spaceId, sid, runId, session));
      if (following !== followRef.current) return;
      if (!url) {
        // A failed ticket has no EventSource error callback. Use the same authorized
        // polling endpoint as a dropped stream, preserving this session and run.
        pollUntilDone(sid, runId);
        return;
      }
      const es = new EventSource(url);
      sseRef.current = es;
      let accumulated = "";
      // The SSE endpoint sends only the DELTA of new steps each tick (unlike the plain poll
      // route's full-list response) — accumulate locally so the completed message can carry the
      // whole trail, same reasoning as `accumulated` above for the answer text itself.
      let activitySteps: LiveRunStep[] = [];
      // Same overlapping-callback defense as pollUntilDone's `settled`: EventSource auto-reconnects
      // on a dropped connection, and a reconnect can redeliver a "done" the browser had already
      // queued for onmessage before the drop — without this, that shows up as the exact same
      // "duplicated reply/approval card" bug via the SSE path instead of the polling one.
      let doneHandled = false;

      es.onmessage = (evt) => {
        try {
          const data = parseRunStreamFrame(evt.data);
          if (!data) return; // malformed SSE chunk — ignore
          if (data.type === "activity" && data.steps?.length) {
            // Merge, never append: the stream re-sends a step whenever its text has grown (that's
            // what makes a sentence appear as it's written), so appending would print each
            // fragment as its own row. See mergeActivitySteps.
            activitySteps = mergeActivitySteps(activitySteps, data.steps);
            setLiveActivity(activitySteps);
          } else if (data.type === "delta" && data.content) {
            // Splice at the offset the server names rather than blindly appending. Appending is
            // correct exactly once: a reconnect, or attaching to a run already in progress,
            // would otherwise concatenate text that is already there. `offset` is absent on
            // older servers, where appending remains the right behaviour.
            accumulated = applyAnswerDelta(accumulated, data);
            setStreamingContent(accumulated);
          } else if (data.type === "done") {
            if (doneHandled) return;
            doneHandled = true;
            closeSSE();
            setStreamingContent("");
            setIsLoading(false);
            setStopping(false);
            setLiveActivity([]);
            clearActiveRunId(spaceId, sessionKey);
            // The backend sends "done" for completed/failed/cancelled/awaiting_approval alike
            // (a run waiting on a person is not "still working" — see the server-side comment);
            // read the real status rather than assuming success, or a failed/declined run would
            // render as though it had answered normally.
            const plan = planDoneFrame({ data, runId, accumulated, isUserStopped: isUserStoppedError });
            setLastRun(plan.lastRun);
            if (plan.finalize && plan.answerText) {
              finalizeAnswer(plan.lastRun.id, plan.answerText, activitySteps, data.pending_approval, data.pending_question, data.deferred_approvals, accumulated);
            } else if (plan.failure) {
              if (plan.failure.kind === "billing") setBillingWall({ code: plan.failure.code, message: plan.failure.message });
              else setError(plan.failure.message);
            }
            if (plan.handleLiveFailure) void handleLiveFailure(sid);
            // Same "a real, still-open approval must not vanish along with an unrelated
            // failure" rule as the plain-polling fallback below.
            if (plan.deferredApprovals) {
              const deferred = plan.deferredApprovals;
              setMessages((prev) => [
                ...prev,
                {
                  id: `msg_${Date.now()}`, role: "assistant",
                  content: t("run.approvalFirst"),
                  created_at: new Date().toISOString(),
                  deferredApprovals: deferred,
                },
              ]);
            }
          } else if (data.type === "error") {
            if (doneHandled) return;
            doneHandled = true;
            closeSSE();
            setStreamingContent("");
            setIsLoading(false);
            setLiveActivity([]);
            clearActiveRunId(spaceId, sessionKey);
            setError(userFacingErrorMessage(data.message, data.error_code, t("run.failed")));
          }
        } catch {
          // malformed SSE chunk — ignore
        }
      };

      es.onerror = () => {
        closeSSE();
        if (doneHandled) return;
        // Partial text may already be on screen: keep it visible, stay in the loading state and
        // follow the same run id by polling until a terminal status (or the poll stall timeout,
        // which shows the background notice and keeps the stored active-run id for reattach).
        pollUntilDone(sid, runId, accumulated);
      };
    },
    [spaceId, sessionKey, session, closeSSE, pollUntilDone, finalizeAnswer, handleLiveFailure, isUserStoppedError]
  );

  // Single entry point for "start following this run's status" — both send() (a run it just
  // started) and the reattach-on-mount effect (a run it found already in flight) go through this,
  // so attachedRunIdRef guarantees streamRun is only ever opened once per runId no matter which
  // path gets there first or how many times either path fires.
  const attachToRun = React.useCallback(
    (sid: string, runId: string) => {
      if (!shouldOpenRunStream(attachedRunIdRef.current, runId)) return;
      attachedRunIdRef.current = runId;
      void streamRun(sid, runId);
    },
    [streamRun]
  );
  // See attachToRunRef's own declaration for why this indirection exists (breaks a genuine mutual
  // dependency between refreshInterrupted, defined earlier, and attachToRun/streamRun, defined
  // here).
  React.useEffect(() => { attachToRunRef.current = attachToRun; }, [attachToRun]);

  // Poll (short-lived, bounded) for handleResumeRun's continuation run id to appear after an
  // approval, then attach to it via the SAME pollRun/streamRun machinery an ordinary run uses —
  // this is what makes the continuation's own tool calls show a real activity trail instead of
  // silently only appearing on the next reload with none. Registers the message-merge mapping
  // BEFORE attaching, so finalizeAnswer already knows to fold this run's answer into messageId.
  const watchForResume = React.useCallback(
    // messageId is optional: the persistent session-approvals block (below) isn't attached to any
    // one message, so approving from there has nothing to merge the continuation INTO — it just
    // appends as a new message once ready, via finalizeAnswer's own default branch.
    (approvalId: string, messageId?: string) => {
      if (!chatSessionId) return;
      const deadline = Date.now() + RESUME_WINDOW_MS;
      const tick = async () => {
        let resumedRunId: string | null = null;
        try {
          resumedRunId = (await getApprovalResumeStatus(spaceId, approvalId, session)).resumed_run_id ?? null;
        } catch {
          /* keep trying until the deadline — a transient lookup failure here just means one more
             wait; the approval itself already succeeded regardless. */
        }
        const step = nextResumeStep({ resumedRunId, now: Date.now(), deadline });
        if (step.action === "attach") {
          if (messageId) resumeOriginRef.current.set(step.runId, messageId);
          setIsLoading(true);
          storeActiveRunId(spaceId, step.runId, sessionKey);
          attachToRun(chatSessionId, step.runId);
        } else if (step.action === "retry") {
          window.setTimeout(() => void tick(), step.delayMs);
        }
      };
      void tick();
    },
    [spaceId, chatSessionId, sessionKey, session, attachToRun]
  );

  // App tools: the bot called a tool the open micro-app declared. Run it there, hand the result back,
  // and follow the continuation in the same message bubble, like an answered question.
  const runPendingAppTool = React.useCallback((messageId: string, pending: AgentRun["pending_question"]) => {
    const call = pendingAppToolCall(pending);
    if (!call || !chatSessionId) return;
    void (async () => {
      const result = await runAppToolCall(call);
      try {
        const { resumed_run_id } = await submitAppToolResult(spaceId, chatSessionId, call.call_id, result, session);
        if (resumed_run_id) {
          resumeOriginRef.current.set(resumed_run_id, messageId);
          setIsLoading(true);
          storeActiveRunId(spaceId, resumed_run_id, sessionKey);
          attachToRun(chatSessionId, resumed_run_id);
        } else watchForResume(call.call_id, messageId);
      } catch (err) {
        setError(err instanceof Error ? err.message : t("run.appResult"));
      }
    })();
  }, [spaceId, chatSessionId, sessionKey, session, attachToRun, watchForResume]);
  React.useEffect(() => { runPendingAppToolRef.current = runPendingAppTool; }, [runPendingAppTool]);

  // §A1.27: reattach to an in-flight run on mount (a reload, or a remount from navigating away
  // and back within the same tab) instead of only showing history with no sign a run is still
  // going. Runs once chatSessionId is resolved (i.e. init() above has finished).
  // The durable continue-offer is read on every mount — that is what makes it survive a refresh
  // or a closed tab. Separate from the in-flight-run reattach below: a thread can perfectly well
  // have an unfinished run to continue and nothing currently running.
  React.useEffect(() => {
    if (!chatSessionId) return;
    void checkInterruptedRun(chatSessionId);
  }, [chatSessionId, checkInterruptedRun]);

  // Reattach to a run that is still going.
  //
  // The server is asked first, and that is the whole point: sessionStorage is per-tab, so a run
  // started before you closed the tab was invisible to the tab you came back in — the agent kept
  // working and you saw a silent transcript. `getActiveRun` answers from durable state, so this
  // works from a new tab, another browser, or a different device. The stored id is kept as a
  // fallback for the case the server lookup itself fails, since it is still right within one tab.
  //
  // What arrives with the answer matters as much as the id: the steps and half-written reply
  // accumulated while you were away are painted immediately, THEN the live stream continues — so
  // coming back looks like catching up, not like starting over.
  React.useEffect(() => {
    if (!chatSessionId) return;
    let cancelled = false;
    (async () => {
      let activeRunId: string | null = null;
      try {
        const active = await getActiveRun(spaceId, chatSessionId, session);
        if (cancelled) return;
        if (active.active && active.run_id) {
          activeRunId = active.run_id;
          if (active.live_steps?.length) setLiveActivity(active.live_steps);
          if (active.partial_answer) setStreamingContent(active.partial_answer);
        } else {
          // A failed run may have no assistant message to carry metadata.run_id. Prefer the
          // server's latest durable task ID, then fall back to a persisted assistant message.
          activeRunId = active.latest_run_id ?? latestPersistedRunId ?? null;
        }
      } catch {
        // Fall back to this tab's own memory of what it started.
        activeRunId = getActiveRunId(spaceId, sessionKey) ?? latestPersistedRunId ?? null;
      }
      if (cancelled || !activeRunId) return;
      try {
        const run = await pollRun(spaceId, chatSessionId, activeRunId, session);
        if (cancelled) return;
        if (planMountedRun(run).action === "attach") {
          setIsLoading(true);
          storeActiveRunId(spaceId, activeRunId, sessionKey);
          attachToRun(chatSessionId, activeRunId);
        } else {
          // Already resolved while we were away — messages are loaded, and this status is for Stats.
          setLastRun(run);
          clearActiveRunId(spaceId, sessionKey);
          setLiveActivity([]);
          setStreamingContent("");
        }
      } catch {
        // Can't confirm the run's state — leave it be rather than guess; the next send will
        // overwrite the stored id regardless.
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- attachToRun/session intentionally
    // excluded: this should only re-run when the session actually changes, not on every render
    // attachToRun/session identity happens to change.
  }, [chatSessionId, latestPersistedRunId, spaceId, sessionKey]);

  const refreshSessionApprovals = React.useCallback(async () => {
    if (!chatSessionId) return;
    try {
      const all = await listApprovals(spaceId, session);
      const open = all.filter((a) => a.session_id === chatSessionId);
      const openIds = new Set(open.map((a) => a.id));
      const gone = [...seenOpenApprovalIds.current].filter((id) => !openIds.has(id));
      for (const id of openIds) seenOpenApprovalIds.current.add(id);
      if (gone.length) {
        for (const id of gone) seenOpenApprovalIds.current.delete(id);
        setResolvedApprovalIds((prev) => new Set([...prev, ...gone]));
      }
      setSessionApprovals(open);
    } catch {
      // A failed refresh leaves the last-known list showing rather than blanking it — the
      // separate /approvals page is the fallback if this keeps failing.
    }
  }, [spaceId, chatSessionId, session]);

  // Poll this thread's own still-open approvals independent of any live run this tab happens to
  // be watching — this is what makes an approval opened before this tab was here (or resolved
  // from the separate /approvals page) actually show up and clear here too.
  React.useEffect(() => {
    if (!chatSessionId) return;
    void refreshSessionApprovals();
    // While a run is live, a delegated worker can open an approval at any moment and the planner is
    // blocked on it, so check quickly; an idle thread only needs the slower background check.
    const timer = window.setInterval(() => void refreshSessionApprovals(), isLoading ? 3_000 : 8_000);
    return () => window.clearInterval(timer);
  }, [chatSessionId, refreshSessionApprovals, isLoading]);

  // Lazy session creation: the very first send in a fresh thread/Home mints the session here, not
  // on mount — mirrors Claude's own "/new" behavior and means a session only ever exists once
  // there's a real message (or a real upload — see pendingUploads below) to attach it to. Shared
  // between `send` and the composer's upload handler, since an upload attached before the first
  // message needs a real session id to know where in the workspace it landed.
  const firstWordsRef = React.useRef("");
  const ensureSessionId = React.useCallback(async (): Promise<string> => {
    if (chatSessionId) return chatSessionId;
    // Link a project thread's session back to the thread server-side, so it never shows up as a
    // second, unrelated conversation in the flat Sessions sidebar (SpaceDO's listSessions
    // excludes anything linked this way) — an assistant/Home session has no threadId and links
    // to nothing, unchanged from before.
    const tid = threadId ?? (createThread ? await createThread(firstWordsRef.current) : undefined);
    const started = await startSession(spaceId, session, undefined, tid);
    storeChatSessionId(spaceId, started.id, sessionKey);
    setChatSessionId(started.id);
    window.dispatchEvent(new CustomEvent("naelao:session-created", { detail: { spaceId, sessionId: started.id, threadId: tid ?? null } }));
    return started.id;
  }, [chatSessionId, spaceId, session, sessionKey, threadId, createThread]);

  // Files attached via the dock's Uploads panel before the message that references them is sent.
  // Cleared once folded into an outgoing goal — see `send` below.
  const [pendingUploads, setPendingUploads] = React.useState<ChatUpload[]>([]);
  // AVOS plan step 6 — the "Cursor for X" visual inspector. Any interactive HTML preview on this
  // page (a workspace/artifact file, the Artifacts side-panel tab, an artifact rendered inline in
  // the transcript — see HtmlPreviewFrame) posts a real DOM `window` message when someone clicks
  // an element inside it; this ONE listener is what makes every one of those surfaces work without
  // threading a callback prop through each of them individually. Cleared once folded into an
  // outgoing goal, same lifecycle as pendingUploads above.
  const [inspectedElement, setInspectedElement] = React.useState<InspectedElement | null>(null);
  React.useEffect(() => {
    function onMessage(e: MessageEvent) {
      const inspectors = Array.from(
        document.querySelectorAll<HTMLIFrameElement>('iframe[data-naelao-dom-inspector="true"]')
      ).flatMap((frame) => frame.contentWindow ? [frame.contentWindow] : []);
      if (!isTrustedDomInspectionMessage(e.source, e.data, inspectors)) return;
      setInspectedElement({ selector: e.data.selector, tag: e.data.tag, text: e.data.text });
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);
  // "Continue a heartbeat session as a normal one": the first real message SENT into an existing
  // session opened by explicit id (sessionId prop — a fresh Home/thread session is never a
  // heartbeat one, so this is safely scoped to skip the extra round trip in the common case)
  // promotes it out of the heartbeat filter. Guarded so this fires at most once per mount — after
  // the first attempt it's either already promoted (no-op) or genuinely not a heartbeat session.
  const heartbeatPromoteAttemptedRef = React.useRef(false);

  const sendingRef = React.useRef(false);
  const send = React.useCallback(async (text: string, resent?: OutboxEntry) => {
    const trimmed = text.trim();
    // A resent message carries its own files and element; the composer's belong to the next one.
    const uploadNames = resent ? resent.uploadNames ?? [] : pendingUploads.map((upload) => upload.name);
    const inspected = resent ? resent.inspected ?? null : inspectedElement;
    if (isSendBlocked({ trimmed, uploadCount: uploadNames.length, hasInspectedElement: Boolean(inspected), isLoading })) return;
    // Written down before anything is sent, so the words survive a lost connection or a reload.
    const entry = resent ?? outbox.create(trimmed, { uploadNames: uploadNames.length ? uploadNames : undefined, inspected: inspected ?? undefined });
    if (isHeld(entry.id)) return;
    // Busy from here, before any wait, so nothing else is sent alongside.
    setIsLoading(true);
    const release = await claim(entry.id);
    // Null: another tab is sending it. Gone: another tab has sent it.
    if (!release || !outbox.get(entry.id)) { release?.(); setIsLoading(false); return; }
    outbox.patch(entry.id, { error: undefined, refused: false });
    sendingRef.current = true;
    // After a refusal, a retry takes the model and effort chosen by then.
    const failed = (cause: unknown, message: string) => { const after = afterFailure(cause); outbox.patch(entry.id, { error: message, ...after, ...(after.refused ? { options: undefined } : {}) }); };
    try {
    firstWordsRef.current = trimmed;
    setError(null);
    setBillingWall(null);
    setBackgroundNotice(null);
    setRetryStatus(null);
    setStreamingContent("");
    setLiveActivity([]);
    const optimistic: Message = { id: `optimistic_${entry.id}`, role: "user", content: trimmed, created_at: new Date().toISOString() };
    // Once saved, the bubble takes the server's id, so editing or asking again can remove that row.
    let savedId = optimistic.id;
    if (!entry.messageId || !messages.some((message) => message.id === entry.messageId)) setMessages((prev) => [...prev, optimistic]);
    if (sharedProject && threadId) {
      let posted = false;
      const asked = { text: trimmed, stopped: false };
      projectAskRef.current = asked;
      try {
        const sid = await ensureSessionId();
        outbox.patch(entry.id, { sessionId: sid });
        await postUserMessage(spaceId, sid, trimmed, session, entry.id);
        posted = true;
        outbox.remove(entry.id);
        // Every slot taken: say so and ask again until one is free or the person stops.
        while (sharedProject.hasBots && !asked.stopped && (await replyInProjectChat(spaceId, session, sharedProject.id, threadId, trimmed)).queued) {
          setProjectQueued(true);
          await new Promise((resolve) => setTimeout(resolve, 3_000));
        }
        setProjectQueued(false);
        setMessages(await getMessages(spaceId, sid, session));
      } catch (err) {
        const detail = userFacingErrorMessage(err, err instanceof ApiError ? err.errorCode : undefined, posted ? t("send.noReply") : t("send.failed"));
        if (!asked.stopped) setError(posted ? t("send.sent", { detail }) : detail);
        if (!posted) { failed(err, detail); setMessages((prev) => prev.filter((m) => m.id !== optimistic.id)); }
      }
      projectAskRef.current = null;
      setProjectQueued(false);
      setStopping(false);
      setIsLoading(false);
      return;
    }
    if (group && threadId && projectId) {
      let sid: string | undefined;
      let posted = false;
      try {
        sid = await ensureSessionId();
        outbox.patch(entry.id, { sessionId: sid });
        await postUserMessage(spaceId, sid, trimmed, session, entry.id);
        posted = true;
        outbox.remove(entry.id);
        const result = await mentionRun(spaceId, sid, { text: trimmed, project_id: group.rootProjectId ?? projectId, thread_id: threadId }, session);
        const outcome = groupMentionOutcome(result.dispatched);
        if (result.chain_limit_reached) setBackgroundNotice(t("bots.limit"));
        else if (outcome.notice) setBackgroundNotice(outcome.notice);
        if (outcome.error) setError(outcome.error);
      } catch (err) {
        const detail = userFacingErrorMessage(err, err instanceof ApiError ? err.errorCode : undefined, posted ? t("send.noReply") : t("send.failed"));
        setError(posted ? t("send.sent", { detail }) : detail);
        if (!posted) failed(err, detail);
      }
      try {
        if (sid) setMessages(await getMessages(spaceId, sid, session));
        else setMessages((prev) => prev.filter((m) => m.id !== optimistic.id));
      } catch {
        if (!posted) setMessages((prev) => prev.filter((m) => m.id !== optimistic.id));
      }
      setIsLoading(false);
      return;
    }
    if (shouldPostToGroupOnly({ threadChatKind, trimmed, uploadCount: pendingUploads.length, hasInspectedElement: Boolean(inspectedElement), senderId: session.endUserId, mentionNames: mentionNames ?? [], history: messages })) {
      // Group chat with other people in it and no @mention: post to the people, do not run the bot.
      try {
        const sid = await ensureSessionId();
        outbox.patch(entry.id, { sessionId: sid });
        await postUserMessage(spaceId, sid, trimmed, session, entry.id);
        outbox.remove(entry.id);
        setMessages(await getMessages(spaceId, sid, session));
        setBackgroundNotice(groupOnlyNotice(mentionNames ?? []));
      } catch (err) {
        const detail = userFacingErrorMessage(err, err instanceof ApiError ? err.errorCode : undefined, t("send.failed"));
        setError(detail);
        if (outbox.get(entry.id)) failed(err, detail);
      }
      setIsLoading(false);
      return;
    }
    try {
      const sid = await ensureSessionId();
      if (sessionId && !heartbeatPromoteAttemptedRef.current) {
        heartbeatPromoteAttemptedRef.current = true;
        void promoteSessionIfHeartbeat(spaceId, sid, session);
      }
      // A path relative to the agent's OWN r2-workspace root (see workspacePrefix() /
      // uploadsPrefix() on the agents worker) — the model can read it directly with
      // r2-workspace.read_file without needing to discover its own session id first.
      const goal = buildRunGoal({ trimmed, sid, uploadNames, inspectedElement: inspected });
      if (!resent) { setPendingUploads([]); setInspectedElement(null); }
      const options = entry.options ?? { ...(temporary ? { temporary: true } : {}), ...buildRunOptions({
        modelIsExplicit,
        selectedModel,
        selectedEffort,
        selectedSpeed,
        selectedReasoningLevel,
        selectedAgentId,
        projectId,
        uploadNames,
      }) };
      outbox.patch(entry.id, { sessionId: sid, options });
      if (options.temporary) rememberTemporaryChat(sid);
      const { agentRunId } = await sendMessage(
        spaceId,
        sid,
        goal,
        session,
        options,
        (attempt, max) => setRetryStatus({ attempt, max }),
        {
          clientMessageId: entry.id,
          onPosted: (message) => {
            outbox.patch(entry.id, { messageId: message.id });
            savedId = message.id;
            setMessages((prev) => prev.map((m) => m.id === optimistic.id ? { ...m, id: savedId } : m));
          },
          beforeRun: () => outbox.patch(entry.id, { runDispatched: true }),
        }
      );
      outbox.remove(entry.id);
      setRetryStatus(null);
      storeActiveRunId(spaceId, agentRunId, sessionKey);
      attachToRun(sid, agentRunId);
    } catch (err) {
      setIsLoading(false);
      setRetryStatus(null);
      setMessages((prev) => prev.filter((m) => m.id !== savedId));
      // The dispatch POST itself failing on a billing gate (rare — apps/shell doesn't send
      // Prefer: respond-sync, so this normally surfaces later via the async run's own error_code
      // above, not here) still deserves the same dialog rather than a bare banner.
      if (err instanceof ApiError && err.errorCode && BILLING_ERROR_CODES.has(err.errorCode)) {
        setBillingWall({ code: err.errorCode, message: err.message });
      } else {
        setError(userFacingErrorMessage(err, err instanceof ApiError ? err.errorCode : undefined, t("send.failed")));
      }
      failed(err, userFacingErrorMessage(err, err instanceof ApiError ? err.errorCode : undefined, t("send.failed")));
    }
    } finally {
      sendingRef.current = false;
      release();
      outbox.refresh();
    }
  }, [outbox.create, outbox.get, outbox.patch, outbox.remove, outbox.refresh, isLoading, pendingUploads, inspectedElement, ensureSessionId, spaceId, sessionKey, session, attachToRun, selectedModel, modelIsExplicit, selectedEffort, selectedSpeed, selectedReasoningLevel, selectedAgentId, sessionId, projectId, group, threadId, chatSessionId, threadChatKind, mentionNames, messages, sharedProject, temporary]);

  /**
   * A message typed while the agent is still working.
   *
   * The composer used to be disabled outright, which meant a thought you had mid-run was simply
   * lost unless you held it in your head until the reply landed. Queued messages are sent
   * automatically, in order, as soon as the run finishes — so you can keep talking at your own
   * pace rather than the agent's.
   */
  const [queued, setQueued] = React.useState<OutboxEntry[]>([]);
  const enqueue = React.useCallback((text: string) => {
    const entry = outbox.create(text);
    setQueued((current) => [...current, entry]);
  }, [outbox.create]);
  const clearQueued = React.useCallback(() => {
    for (const entry of queued) outbox.remove(entry.id);
    setQueued([]);
  }, [queued, outbox.remove]);

  // Generated widgets are validated before rendering. Fold their typed interaction back into
  // the same planner conversation as a structured user action; if a run is active, queue it so
  // the interaction cannot be dropped or race the current run.
  const handleWidgetAction = React.useCallback((widgetId: string, value: unknown) => {
    const action = `The user interacted with UI widget "${widgetId}". Action value: ${JSON.stringify(value)}. Continue the task using this choice.`;
    if (isLoading) enqueue(action);
    else void send(action);
  }, [isLoading, send, enqueue]);

  /** Stop the run in flight — OR, if the agent is between retry attempts (the backoff wait, no
   *  server-side run actually executing), end that retry loop right here. Optimistic on the
   *  button, authoritative on the server: the agent reports what it had already completed, so
   *  stopping is never the same as losing the work. */
  const handleStop = React.useCallback(async () => {
    const projectAsk = projectAskRef.current;
    if (sharedProject && threadId) {
      if (!projectAsk) return;
      projectAsk.stopped = true;
      setStopping(true);
      await stopProjectReply(spaceId, session, sharedProject.id, threadId, projectAsk.text).catch(() => { projectAsk.stopped = false; setStopping(false); });
      return;
    }
    if (!chatSessionId) return;
    // Waiting between retries: there is nothing running server-side to cancel — the run that
    // failed already terminated. Clicking Stop here ends the retry loop and shows the dialog
    // immediately, distinguishing "you stopped it" from a run that's still genuinely executing.
    if (selfHealStatus?.mode === "waiting") {
      stopPendingRetry(chatSessionId);
      return;
    }
    // The stored id is the run now going; lastRun may still be the one before it.
    const runId = getActiveRunId(spaceId, sessionKey) ?? lastRun?.id;
    if (!runId) return;
    setStopping(true);
    try {
      await cancelRun(spaceId, chatSessionId, runId, session);
    } catch {
      // The run may have finished in the same instant — the poll below settles it either way, so
      // there is nothing useful to show for a failed stop on an already-finished run.
    }
  }, [lastRun, chatSessionId, spaceId, sessionKey, session, selfHealStatus, stopPendingRetry, sharedProject, threadId]);

  const handleSubmit = React.useCallback(async () => {
    const trimmed = input.trim();
    if (!trimmed) return;
    setInput("");
    // Mid-run, the message is queued rather than dropped — the drain effect below sends it the
    // moment the agent is free, in the order you typed.
    if (isLoading) {
      enqueue(trimmed);
      return;
    }
    await send(trimmed);
  }, [input, send, isLoading, enqueue, setInput]);

  // Drain the queue when the agent goes idle. One at a time and in order: sending them together
  // would collapse several separate thoughts into one goal, which is not what was typed.
  React.useEffect(() => {
    if (isLoading || queued.length === 0) return;
    const [next, ...rest] = queued;
    setQueued(rest);
    void send(next!.text, next!);
  }, [isLoading, queued, send]);

  // 11.G14: what did not go out is sent again when the chat opens and when the connection returns, one at
  // a time. A message whose run start went unanswered is looked for on the server first.
  const [resume, setResume] = React.useState<string[]>([]);
  const sendRef = React.useRef(send);
  sendRef.current = send;
  const busyRef = React.useRef(isLoading);
  busyRef.current = isLoading;
  const resumingRef = React.useRef(false);
  const queuedIds = React.useRef(new Set<string>());
  queuedIds.current = new Set(queued.map((entry) => entry.id));
  React.useEffect(() => {
    if (initializing) return;
    const collect = () => setResume(outbox.all().filter((entry) => autoResends(entry) && !isHeld(entry.id) && !queuedIds.current.has(entry.id)).map((entry) => entry.id));
    collect();
    window.addEventListener("online", collect);
    return () => window.removeEventListener("online", collect);
  }, [initializing, outbox.all]);

  /** True when a run is going and this chat now follows it; the message must wait or is already answered. */
  const followActiveRun = React.useCallback(async (sid: string) => {
    const active = await getActiveRun(spaceId, sid, session);
    if (!active.active || !active.run_id) return false;
    setIsLoading(true);
    storeActiveRunId(spaceId, active.run_id, sessionKey);
    attachToRun(sid, active.run_id);
    return true;
  }, [spaceId, session, sessionKey, attachToRun]);

  const deliver = React.useCallback(async (id: string) => {
    const entry = outbox.get(id);
    if (!entry || isHeld(id)) return;
    const later = () => setResume((items) => [id, ...items]);
    if (entry.sessionId) {
      try {
        const history = entry.runDispatched ? await getMessages(spaceId, entry.sessionId, session) : null;
        const answered = history ? wasAnswered(history, entry.messageId) : false;
        const running = !answered && await followActiveRun(entry.sessionId);
        const step = resumeStep(entry, { answered, running });
        if (step === "drop") { outbox.remove(id); if (answered) setMessages(history!); return; }
        if (step === "wait") { later(); return; }
      } catch (err) {
        outbox.patch(id, { error: userFacingErrorMessage(err, undefined, t("send.failed")) });
        return;
      }
    }
    // Something else was sent while we asked: wait for it.
    if (busyRef.current) { later(); return; }
    await sendRef.current(entry.text, entry);
  }, [outbox.get, outbox.remove, outbox.patch, spaceId, session, followActiveRun]);

  React.useEffect(() => {
    if (initializing || isLoading || queued.length > 0 || resume.length === 0 || resumingRef.current) return;
    const [next, ...rest] = resume;
    resumingRef.current = true;
    setResume(rest);
    void deliver(next!).finally(() => { resumingRef.current = false; setResume((items) => [...items]); });
  }, [initializing, isLoading, queued, resume, deliver]);

  const retrySend = React.useCallback((id: string) => {
    setError(null);
    setResume((items) => [id, ...items.filter((item) => item !== id)]);
  }, []);

  // Home hands its opening line over here rather than duplicating the chat surface on the landing
  // page. Guarded by a ref, not just the empty-history check: React 18 StrictMode double-invokes
  // effects in development, and "send the user's first message twice" is not a dev-only annoyance
  // — it would bill two real agent runs.
  // Edit-and-ask-again on the last thing the user said. Scoped to the last message deliberately:
  // editing an earlier one would have to discard every exchange after it, and a destructive
  // rewrite of the conversation is not what someone fixing a typo is asking for.
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editDraft, setEditDraft] = React.useState("");
  /** Which message last received a tap — the touch equivalent of :hover for the action row. */
  const [revealedActionsId, setRevealedActionsId] = React.useState<string | null>(null);
  const lastUserMessageId = React.useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) if (messages[i]!.role === "user") return messages[i]!.id;
    return null;
  }, [messages]);

  const askAgain = React.useCallback(
    async (messageId: string, text: string) => {
      // Drop the edited message and everything after it, then ask again — on the SERVER as well as
      // in the view. Truncating only locally used to leave the original question and answer in the
      // transcript, so the next reload rendered the old pair and the new pair: four bubbles for
      // what the user experienced as one correction.
      setMessages((prev) => {
        const idx = prev.findIndex((m) => m.id === messageId);
        return idx === -1 ? prev : prev.slice(0, idx);
      });
      // Best-effort: a failed cleanup must not cost the user their re-ask. Worst case the stale
      // pair reappears on reload — exactly the old behaviour, never worse. A client-minted id
      // (`optimistic_`/`msg_`) has no server row to truncate from, so skip the pointless round trip.
      const sid = chatSessionId;
      const clientMinted = messageId.startsWith("optimistic_") || messageId.startsWith("msg_");
      if (sid && !clientMinted) {
        await truncateMessagesFrom(spaceId, sid, messageId, session).catch(() => {});
      }
      await send(text);
    },
    [send, chatSessionId, spaceId, session]
  );

  const submitEdit = React.useCallback(async (messageId: string) => {
    const text = editDraft.trim();
    if (!text) return;
    setEditingId(null);
    await askAgain(messageId, text);
  }, [editDraft, askAgain]);
  /** Try again: the last question, asked anew in a new run, replacing its reply. */
  const regenerate = React.useCallback(async () => {
    const asked = messages.find((message) => message.id === lastUserMessageId);
    if (asked && !isLoading) await askAgain(asked.id, asked.content);
  }, [messages, lastUserMessageId, isLoading, askAgain]);

  const initialSentRef = React.useRef(false);
  // Latched separately from the prop. The caller strips the message from the URL as soon as it has
  // handed it over, so by the time this surface is ready to send, the prop may already have gone
  // back to undefined — which is exactly how a user's first message came to be dropped in silence.
  // Defence in depth alongside the page's own latch: whoever passes it, the first non-empty value
  // wins and cannot be retracted.
  const pendingInitialRef = React.useRef<string | null>(null);
  if (initialMessage && !pendingInitialRef.current && !initialSentRef.current) {
    pendingInitialRef.current = initialMessage;
  }
  React.useEffect(() => {
    const pending = pendingInitialRef.current;
    if (!pending || initializing || initialSentRef.current) return;
    if (messages.length > 0) return;
    initialSentRef.current = true;
    pendingInitialRef.current = null;
    void send(pending);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fires once when the surface is ready.
  }, [initialMessage, initializing]);

  // Coming back to a page that stayed open (another app, a locked phone, a lost network). The browser may have frozen or
  // dropped the live stream meanwhile and the mount-time reattach does not run again, so ask the server and catch up.
  const catchUpRef = React.useRef<() => Promise<void>>(async () => {});
  const catchingUpRef = React.useRef(false);
  catchUpRef.current = async () => {
    const sid = chatSessionId;
    // A group chat re-reads by itself, below. A message still on its way out starts its own run.
    if (!sid || initializing || group || sharedProject || sendingRef.current || catchingUpRef.current) return;
    catchingUpRef.current = true;
    const followed = getActiveRunId(spaceId, sessionKey);
    const before = followRef.current;
    const overtaken = () => sendingRef.current || before !== followRef.current;
    const reread = async () => {
      if (temporary) return [];
      const newest = await getMessages(spaceId, sid, session);
      if (overtaken()) return newest;
      // Keep what is shown when nothing is new: it may carry a card the saved copy does not.
      setMessages((current) => {
        const shown = current[current.length - 1], saved = newest[newest.length - 1];
        return shown?.role === saved?.role && shown?.content === saved?.content ? current : mergeNewest(current, newest);
      });
      return newest;
    };
    try {
      await reread();
      const active = await getActiveRun(spaceId, sid, session);
      if (overtaken()) return;
      let runId = active.active ? active.run_id : undefined;
      const ended = !runId && followed ? await pollRun(spaceId, sid, followed, session) : null;
      if (overtaken()) return;
      if (ended?.status === "running") runId = followed!;
      if (runId) {
        dropFollower();
        setBackgroundNotice(null);
        setIsLoading(true);
        if (active.live_steps?.length) setLiveActivity(active.live_steps);
        if (active.partial_answer) setStreamingContent(active.partial_answer);
        storeActiveRunId(spaceId, runId, sessionKey);
        attachToRun(sid, runId);
        return;
      }
      if (!followed || !ended) return;
      // It finished while we were away.
      const newest = await reread();
      if (overtaken()) return;
      dropFollower();
      clearActiveRunId(spaceId, sessionKey);
      setIsLoading(false);
      setStopping(false);
      setStreamingContent("");
      setLiveActivity([]);
      setRetryStatus(null);
      setBackgroundNotice(null);
      setLastRun(ended);
      if (ended.status === "failed" || ended.status === "cancelled") {
        if (!isUserStoppedError(ended.error)) setError(userFacingErrorMessage(ended.error, ended.error_code, t("run.failed")));
        void checkInterruptedRun(sid);
      } else if (ended.final_answer && !newest.some((message) => message.role === "assistant" && message.content.includes(ended.final_answer!))) {
        finalizeAnswer(followed, ended.final_answer, ended.live_steps ?? [], ended.pending_approval, ended.pending_question, ended.deferred_approvals);
      }
    } catch {
      // Still offline: the next return or reconnect asks again.
    } finally {
      catchingUpRef.current = false;
    }
  };
  React.useEffect(() => {
    const back = () => { if (document.visibilityState === "visible") void catchUpRef.current(); };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("pageshow", back);
    window.addEventListener("online", back);
    return () => {
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("pageshow", back);
      window.removeEventListener("online", back);
    };
  }, []);

  // D04.W10: a group or shared Project chat re-reads when told there is something new, and now and then in case it was not.
  React.useEffect(() => {
    if (!(group || sharedProject) || !chatSessionId || isLoading) return;
    const reread = () => {
      if (document.visibilityState !== "visible") return;
      void getMessages(spaceId, chatSessionId, session).then((newest) => setMessages((current) => mergeNewest(current, newest))).catch(() => {});
    };
    const stop = watchGroupChat(spaceId, chatSessionId, session, reread);
    const timer = window.setInterval(reread, 15_000);
    return () => { stop(); window.clearInterval(timer); };
  }, [Boolean(group), Boolean(sharedProject), chatSessionId, isLoading, spaceId, session.sessionToken]);
  // D04.M2.2: a full first page may have older messages behind it.
  const [historyStart, setHistoryStart] = React.useState<string | null>(null);
  const [loadingEarlier, setLoadingEarlier] = React.useState(false);
  const loadEarlier = React.useCallback(async () => {
    const sid = chatSessionId, first = messages[0]?.id;
    if (!sid || !first) return;
    setLoadingEarlier(true);
    try {
      const older = await getEarlierMessages(spaceId, sid, first, session);
      setMessages((current) => current[0]?.id === first ? [...older, ...current] : current);
      if (older.length < MESSAGE_PAGE) setHistoryStart(sid);
    } catch (err) {
      setError(userFacingErrorMessage(err, undefined, t("history.failed")));
    } finally {
      setLoadingEarlier(false);
    }
  }, [chatSessionId, messages, spaceId, session]);
  const hasEarlier = Boolean(chatSessionId) && messages.length >= MESSAGE_PAGE && historyStart !== chatSessionId;

  // A chat app's live updates were for that app; its reply marks are internal.
  const visibleMessages = React.useMemo(() => messages
    .filter((m) => m.role !== "system" && m.role !== "tool" && !(m.metadata as { channel_update?: boolean } | undefined)?.channel_update)
    .map((m) => { const content = hideReplyMarks(m.content); return content === m.content ? m : { ...m, content }; }), [messages]);

  // Approvals no message on screen already carries a card for.
  const unattachedApprovals = React.useMemo(() => {
    const attached = new Set<string>();
    for (const m of messages) {
      if (m.pendingApproval) attached.add(m.pendingApproval.approval_id);
      if (m.pendingQuestion) attached.add(m.pendingQuestion.question_id ?? m.pendingQuestion.approval_id);
      for (const d of m.deferredApprovals ?? []) attached.add(d.approval_id);
    }
    return sessionApprovals.filter((a) => !attached.has(a.id));
  }, [messages, sessionApprovals]);

  const delegationItems = React.useMemo(() => groupDelegations(visibleMessages), [visibleMessages]);

  const [uploading, setUploading] = React.useState(false);
  const attachFiles = React.useCallback(async (files: File[]) => {
    if (files.length === 0) return;
    if (pendingUploads.length + files.length > 6) { setUploadNotice(t("upload.tooMany")); return; }
    const problem = uploadProblem(files);
    if (problem) { setUploadNotice(problem); return; }
    setUploading(true);
    setUploadNotice(null);
    try {
      const sid = await ensureSessionId();
      const uploaded = await uploadChatFiles(spaceId, sid, files, session, projectId ?? undefined);
      setPendingUploads((current) => [...current, ...uploaded]);
    } catch (cause) {
      setUploadNotice(uploadRefusal(cause, files) ?? t("upload.failed"));
    } finally {
      setUploading(false);
    }
  }, [pendingUploads.length, ensureSessionId, spaceId, session, projectId]);

  /** The person pressed Continue on an unfinished run: follow it in the same bubble. */
  const onInterruptedContinued = React.useCallback((newRunId: string) => {
    if (!chatSessionId) return;
    setInterrupted(null);
    resetSelfHealBudget();
    setError(null);
    setBillingWall(null);
    setIsLoading(true);
    const originId = originMessageIdForRetry();
    if (originId) resumeOriginRef.current.set(newRunId, originId);
    storeActiveRunId(spaceId, newRunId, sessionKey);
    attachToRun(chatSessionId, newRunId);
  }, [chatSessionId, resetSelfHealBudget, originMessageIdForRetry, spaceId, sessionKey, attachToRun]);
  const onInterruptedDismissed = React.useCallback(() => { setInterrupted(null); resetSelfHealBudget(); }, [resetSelfHealBudget]);
  const approvalAnswered = React.useCallback((approvalId: string, resume: boolean, messageId?: string) => {
    setSessionApprovals((prev) => prev.filter((x) => x.id !== approvalId));
    if (resume) watchForResume(approvalId, messageId);
    void refreshSessionApprovals();
  }, [watchForResume, refreshSessionApprovals]);

  return {
    initializing, chatSessionId, messages, visibleMessages, delegationItems, hasEarlier, loadingEarlier, loadEarlier,
    input, setInput, send, submit: handleSubmit, stop: handleStop, stopping, isLoading, projectQueued, replyAnnouncement,
    streamingContent, liveActivity, planSteps, lastRun, latestPersistedRunId,
    error, setError, billingWall, setBillingWall, retryStatus, selfHealStatus, backgroundNotice,
    interrupted, onInterruptedContinued, onInterruptedDismissed,
    unattachedApprovals, resolvedApprovalIds, approvalAnswered, handleWidgetAction,
    queued, clearQueued, unsent: outbox.unsent.filter((entry) => !queued.some((other) => other.id === entry.id)), retrySend, discardSend: outbox.remove, pendingUploads, setPendingUploads, attachFiles, uploading, uploadNotice, setUploadNotice, inspectedElement, setInspectedElement,
    editingId, setEditingId, editDraft, setEditDraft, submitEdit, regenerate, lastUserMessageId,
    temporary, setTemporary,
    /** Only a chat with one person may use that person's own accounts; the server refuses it elsewhere. */
    ownAccounts: !group && !sharedProject,
    model: { selected: selectedModel, set: handleModelChange, effort: selectedEffort, setEffort: handleEffortChange, speed: selectedSpeed, setSpeed: handleSpeedChange, catalog: planCatalog, replaced: replacedModel, replacedByPlan, recentAverageCredits: recentModelAverageCredits, estimatedCredits: estimatedRequestCredits },
    agents: { options: agentOptions, selected: selectedAgentId, set: setSelectedAgentId },
  };
}
export type ChatEngine = ReturnType<typeof useChatEngine>;
