import { activeAppTools } from "../app-tools";
import { API_URL, apiFetch } from "./core";
import type { SessionCredentials } from "./core";
import type { Project } from "./projects";

// ── Chat (sessions + streaming) — ported from apps/portal's proven SSE client ────────────────

export interface Message {
  id: string;
  role: "user" | "assistant" | "system" | "tool";
  content: string;
  created_at: string;
  /** Which identity produced this. A thread can carry the Space Assistant, one or more named
   *  project agents, and people — collapsing all of them into one anonymous "assistant" bubble
   *  makes a multi-agent thread unreadable, and hides who actually did a thing. */
  author_type?: "user" | "agent" | "assistant" | "tool";
  /** The agent's own id for author_type "agent"; the person's id for "user". */
  author_id?: string | null;
  /** Group threads: the project bot (agent definition id) that wrote this assistant message (agent definition id). */
  agent_id?: string | null;
  /** item 79: when this assistant message resulted from consulting a project agent, which
   *  subthread(s) it opened — rendered inline as an expandable card at this exact turn instead
   *  of only in the separate "Assistant" tab. Absent/empty for an ordinary message.
   *  needs_connector/connector_id/connector_name: the assistant tried to use a catalogued but
   *  not-yet-connected app (script-engine's tool-surface.ts) — rendered as an inline "Connect X"
   *  card at this exact turn instead of the connector name only ever appearing in prose. */
  metadata?: {
    provider_usage?: { input_tokens: number; output_tokens: number };
    consulted_threads?: ConsultedThread[];
    workspace_publication?: {
      status?: string;
      review?: { id: string; thread_id?: string | null; status?: string; card?: Record<string, unknown> };
    };
    needs_connector?: boolean;
    connector_id?: string;
    connector_name?: string;
    /** The run that produced this message — durable (see NaelaoAgentDO's own comment on this
     *  field), unlike the client-only `activity` below. Lets a reload re-fetch this exact run's
     *  activity trail via getAgentRunTrace instead of losing it. */
    run_id?: string;
    /** Set by thread.send_message: the business assistant spoke INTO this thread on the owner's
     *  behalf, and (unless awaiting_reply is false) the named agent replied right after. Rendered
     *  as ONE collapsible card covering both, so it doesn't read as the assistant answering its
     *  own question in two adjacent left-aligned bubbles. */
    assistant_delegation?: {
      agent_id?: string | null;
      on_behalf_of_user?: boolean;
      awaiting_reply?: boolean;
    };

    /** Step 5/7/11: artifacts the assistant CREATED during this run — rendered inline as a
     *  preview (iframe for HTML + download) at this turn, like Claude showing an artifact. */
    created_artifacts?: Array<{ artifact_id: string; filename: string; content_type?: string }>;
    widget_events?: Array<{ version: 1; id: string; type: string; data: Record<string, string | number | boolean | null> }>;
    /** Validated display-only output from signed, scoped extension event handlers. */
    widget_deliveries?: Array<{ event_id: string; installation_id: string; extension_id: string; view: {
      title: string; body?: string; tone?: "neutral" | "success" | "warning" | "danger"; layout?: "summary" | "list" | "table" | "progress";
      fields?: Array<{ label: string; value: string }>;
      items?: Array<{ title: string; detail?: string; status?: "pending" | "running" | "complete" | "blocked" | "failed" }>;
      progress?: number;
    } }>;
    /** Versioned immutable citation events emitted by the agent stream. Ordinals are assigned
     * once server-side and are never inferred from render order. */
    citations?: Array<{ version: 1; ordinal: number; identity: string; document_id: string; chunk_id: string; label?: string; heading_path?: string[];
      provenance?: { source_adapter?: string; source_revision?: number; source_content_sha256?: string;
        source_grant_revision?: number; chunk_content_sha256?: string } }>;
  };
  /** CLIENT-ONLY, never persisted server-side: the "currently doing X" activity trail this run
   *  produced (observe/find/gate/reason/run/answer steps, live while the run was in flight — see
   *  LiveRunStep). Attached locally to the completed assistant bubble by Chat.tsx once the run
   *  finishes, so the tool-call/thinking summary stays visible under that turn — lost on reload,
   *  same documented scope as the backend's own in-memory (not persisted) live-progress map. */
  activity?: LiveRunStep[];
  /** CLIENT-ONLY: attached by Chat.tsx when THIS turn's run stopped waiting on a person, so an
   *  inline approval card renders at the exact turn that asked for it. Not persisted — a reload
   *  loses this (the run is still genuinely pending; the separate /approvals inbox is the
   *  durable, reload-safe way to find and answer it). */
  pendingApproval?: RunPendingApproval;
  /** CLIENT-ONLY questionnaire card attached to the live turn that is waiting for an answer. */
  pendingQuestion?: RunPendingApproval;
  /** CLIENT-ONLY, same non-persisted scope as pendingApproval: one or more actions this run
   *  parked and carried on around (as opposed to pendingApproval, where the WHOLE run stopped).
   *  Rendered as the same inline card, one per entry. */
  deferredApprovals?: RunPendingApproval[];
  /** CLIENT-ONLY, set once at creation for a message finalized from a live run THIS session (never
   *  set on a message loaded from history). Tells RevealText to animate this bubble's text in
   *  rather than show it instantly — a reload must never re-animate a message it already showed. */
  justArrived?: boolean;
  /** CLIENT-ONLY: how much of this message's text the viewer had ALREADY watched stream in, in the
   *  live in-flight block, before this bubble replaced it. The live block and the finalized
   *  message are two different render branches, so React unmounts one and mounts the other — the
   *  reveal animation would otherwise restart from empty and re-type text that was just read (the
   *  visible "snap" at stream completion). RevealText seeds itself with this instead. */
  revealedPrefix?: string;
}

export async function decidePullRequestCard(spaceId: string, projectId: string, cardId: string,
  decision: "merge" | "request_changes" | "reject", session?: SessionCredentials): Promise<{ id: string; status: string }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/pull-request-cards/${encodeURIComponent(cardId)}/decision`, {
    method: "POST", body: JSON.stringify({ decision }), ...(session ? { session } : {}),
  });
}

export interface PullRequestCard {
  id: string; status: string; thread_id?: string | null; title?: string; baseBranch?: string;
  forkBranch?: string; baseCommit?: string; headCommit?: string; reasoning?: string; files?: Array<Record<string, unknown>>;
}

export async function listPullRequestCards(spaceId: string, projectId: string, session?: SessionCredentials): Promise<PullRequestCard[]> {
  const response = await apiFetch<{ data?: PullRequestCard[] }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/pull-request-cards?project_id=${encodeURIComponent(projectId)}`,
    session ? { session } : {});
  return response.data ?? [];
}

export async function resolveCitation(
  spaceId: string,
  projectId: string,
  citation: { document_id: string; chunk_id: string },
  session: SessionCredentials
): Promise<{ citation: Record<string, unknown> & { heading_path?: string[] }; content: string }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/citations/${encodeURIComponent(citation.document_id)}/${encodeURIComponent(citation.chunk_id)}`, { session });
}

export interface ConsultedThread {
  thread_id: string;
  agent_id: string;
  title: string;
  session_id?: string;
}

/** One "currently doing X" checkpoint from the script-native loop (observe/find/gate/reason/run/
 *  answer/give_up) — mirrors workers/agents/src/index.ts's LiveRunStep. Live while a run is in
 *  flight (NaelaoAgentDO's in-memory liveRuns map); the SAME shape is what loop.ts persists to
 *  run_traces once the run completes, so a step seen live never changes shape once it's "done". */
export interface LiveRunStep {
  /** What the step read: "outside", "private" or both, comma separated. */
  marks?: string;
  seq: number;
  phase: string;
  name?: string;
  detail?: string;
  ok?: boolean;
  tier?: number;
  duration_ms?: number;
  tokens?: number;
  input_tokens?: number;
  output_tokens?: number;
  usage_source?: "provider";
  /** A reasoning-capable model's own chain-of-thought for a "reason" step, when the model
   *  returned one. Rendered as a separate collapsed "Thoughts" block, not folded into `detail`. */
  thinking?: string;
  /** The live STATUS for this step's action ("Checking your existing projects") — shown beside it
   *  while it runs and REPLACED by the next action's own, so a run of tool calls shows one status
   *  line rather than one per call. See TraceStep's own doc header. */
  narration?: string;
  /** A real MESSAGE the model chose to write to the person on this step. Unlike `narration` it is
   *  never replaced: it renders as its own line in order, so a run reads as message → tool calls →
   *  message → tool calls. Present only on the turns where the model judged one was warranted. */
  message?: string;
  /** For a "run" phase step: the exact arguments the tool was called with — the real command,
   *  not just a duration (Claude Code's own cmd-tool view). Set on both the "begin" and
   *  "complete" checkpoints for the same step. */
  params?: unknown;
  /** For a "run" phase step that succeeded: a size-capped, stringified view of the tool's raw
   *  return value. A failed call's outcome is in `detail` instead. */
  output?: string;
  /** This step is still being written: the model is mid-sentence and the next update will carry
   *  more of the same text under the SAME seq. Merge by seq, never append (see mergeActivitySteps),
   *  or one reasoning turn renders as a dozen half-finished rows. Never set on a persisted trace. */
  partial?: boolean;
  ts: number;
}

/**
 * Fold an incoming batch of activity steps into what's already on screen, keyed by `seq`.
 *
 * The stream now sends a step AGAIN whenever its text has grown — that's what makes a sentence
 * appear as it's written — so a plain append would print each fragment as its own row. Replacing
 * by seq keeps one row per real step, growing in place. Order follows first-appearance so a
 * re-sent step stays where it was rather than jumping to the end of the list.
 */
export function mergeActivitySteps(existing: LiveRunStep[], incoming: LiveRunStep[]): LiveRunStep[] {
  if (incoming.length === 0) return existing;
  const bySeq = new Map<number, LiveRunStep>();
  for (const s of existing) bySeq.set(s.seq, s);
  for (const s of incoming) bySeq.set(s.seq, s);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/** Re-fetches a COMPLETED run's persisted activity trail (§A1 HX1's run_traces, the same shape
 *  live_steps already used) — what makes a reload able to show the activity sequence again for a
 *  message that carries metadata.run_id, instead of the trail being gone the moment the client's
 *  own in-memory copy is. Business-member end users and builders alike; see the route's own
 *  header on the agents worker for the gating rationale. */
export async function getAgentRunTrace(
  spaceId: string,
  sessionId: string,
  runId: string,
  session: SessionCredentials
): Promise<LiveRunStep[]> {
  const res = await apiFetch<{ run_id: string; trace: LiveRunStep[] }>(
    `/v1/spaces/${spaceId}/sessions/${sessionId}/agent/runs/${runId}/trace`,
    { session }
  );
  return res.trace ?? [];
}

/** What a run is waiting on a PERSON for — the data an inline in-chat approval card renders.
 *  Mirrors workers/agents/src/index.ts's RunPendingApproval. */
export interface RunPendingApproval {
  approval_id: string;
  action_name: string;
  params?: Record<string, unknown>;
  /** Why a rule is asking, when it is not simply the person's approval settings. */
  description?: string;
  expires_at?: number;
  kind?: "approval" | "question";
  question_id?: string;
  question?: string;
  options?: string[];
  questions?: Array<{ question: string; options?: string[] }>;
  /** Set when the run is waiting for the person's app to run one of its own tools (see lib/app-tools). */
  app_tool?: { call_id: string; name: string; args: Record<string, unknown>; source: string };
}

export interface AgentRun {
  id: string;
  /** `awaiting_approval` means the run paused at a gate and is waiting on a PERSON, not on the
   *  machine. It is not terminal and it is not a failure — the work is intact and continues once
   *  someone answers, which is a completely different thing to tell a user than "still working". */
  status: "running" | "completed" | "failed" | "cancelled" | "awaiting_approval";
  final_answer?: string;
  /** The answer as the model is WRITING it, present only while status is "running". Distinct from
   *  final_answer so a client can tell "still growing" from "this is the result" — render it, but
   *  never treat it as the run having finished. */
  partial_answer?: string;
  error?: string;
  /** Machine-readable classification of `error` when it's a billing gate (insufficient_credits,
   *  subscription_inactive, quota_exceeded, infra_quota_exceeded, ...) — lets a client render an
   *  upgrade dialog instead of a bare error banner. Absent for any non-billing failure. */
  error_code?: string;
  /** New steps recorded since the run started, present only while status is "running" — see
   *  LiveRunStep's own doc. */
  live_steps?: LiveRunStep[];
  /** Present when status is "awaiting_approval" — which action, with what parameters. */
  pending_approval?: RunPendingApproval;
  pending_question?: RunPendingApproval;
  /** Actions the run parked and carried on around — distinct from pending_approval (which means
   *  the WHOLE run suspended). A run can finish (or even fail on something unrelated afterward)
   *  while still carrying one or more of these — they must be rendered regardless of `status`. */
  deferred_approvals?: RunPendingApproval[];
}

/** POST /v1/spaces/:spaceId/sessions — start a new chat session.
 *  `title` rides in the session's own metadata (SpaceDO has no title column) so the recent-
 *  sessions list can label a conversation without an N+1 fetch of every session's first message.
 *  `threadId`, when this session is the chat transport for a structural project thread (not a
 *  bare assistant/Home conversation), links the two server-side (threads.session_id) — without
 *  it the thread's own session was indistinguishable from a top-level conversation and leaked
 *  into the flat Sessions sidebar as an apparent duplicate. */
export async function startSession(
  spaceId: string,
  session: SessionCredentials,
  title?: string,
  threadId?: string
): Promise<{ id: string; space_id: string }> {
  const body: Record<string, unknown> = {};
  if (title) body.metadata = { title };
  if (threadId) body.thread_id = threadId;
  return apiFetch(`/v1/spaces/${spaceId}/sessions`, { method: "POST", body: JSON.stringify(body), session });
}

export interface SessionSummary {
  id: string;
  status: string;
  created_at: string;
  updated_at: string;
  /** Derived from metadata.title (set at creation from the opening message). */
  title: string | null;
  /** The schedule whose run this chat is, when it is one. */
  schedule_id?: string | undefined;
}

/**
 * If the given session is a heartbeat/cron-wake session (metadata.session_kind === "heartbeat"),
 * clears that flag so it starts appearing in the ordinary Sessions list/recents like any other
 * conversation — the "continue a heartbeat session as a normal one" ask. Never a no-op silent
 * failure: an already-promoted or ordinary session is simply left alone. `metadata` is a whole-
 * object PATCH server-side (updateSession), not a merge — so this reads the current value first
 * and writes back everything except the one key, rather than clobbering `title`/anything else.
 */
export async function promoteSessionIfHeartbeat(spaceId: string, sessionId: string, session: SessionCredentials): Promise<void> {
  try {
    const res = await apiFetch<{ metadata?: string }>(`/v1/spaces/${spaceId}/sessions/${sessionId}`, { session });
    const meta = JSON.parse(res.metadata ?? "{}") as Record<string, unknown>;
    if (meta["session_kind"] !== "heartbeat") return;
    delete meta["session_kind"];
    await apiFetch(`/v1/spaces/${spaceId}/sessions/${sessionId}`, {
      method: "PATCH",
      body: JSON.stringify({ metadata: meta }),
      session,
    });
  } catch {
    // Best-effort — a failed promote just means this session stays filed as a heartbeat one;
    // never blocks the actual message being sent.
  }
}

/** GET /v1/spaces/:spaceId/sessions — the signed-in user's own recent conversations. The
 *  end_user_id filter is applied SERVER-side from verified claims; a client-supplied one is
 *  ignored, so this can only ever return the caller's own sessions. */
export async function listSessions(
  spaceId: string,
  session: SessionCredentials,
  limit = 20,
  kind?: "heartbeat"
): Promise<SessionSummary[]> {
  const res = await apiFetch<{ data?: Array<{ id: string; status: string; created_at: string; updated_at: string; metadata?: string }> }>(
    `/v1/spaces/${spaceId}/sessions?limit=${limit}${kind ? `&kind=${kind}` : ""}`,
    { session }
  );
  return (res.data ?? []).map((row) => {
    let title: string | null = null, schedule: string | undefined;
    try {
      const meta = JSON.parse(row.metadata ?? "{}") as { title?: string; service_identity_id?: string };
      title = meta.title ?? null;
      schedule = meta.service_identity_id?.startsWith("scheduled_job:") ? meta.service_identity_id.slice(14) : undefined;
    } catch {
      // A session whose metadata isn't valid JSON still belongs in the list, just unlabeled.
    }
    return { id: row.id, status: row.status, created_at: row.created_at, updated_at: row.updated_at, title, ...(schedule ? { schedule_id: schedule } : {}) };
  });
}

/** One session's record. Answers 404 for a deleted one, or one that is not the caller's. */
export function getSession(spaceId: string, sessionId: string, session: SessionCredentials): Promise<unknown> {
  return apiFetch(`/v1/spaces/${spaceId}/sessions/${encodeURIComponent(sessionId)}`, { session });
}

export async function getMessages(spaceId: string, sessionId: string, session: SessionCredentials): Promise<Message[]> {
  // Ask for a deep tail explicitly. The server returns the NEWEST `limit` messages, and this client
  // has no "load older" affordance, so whatever is not in this one response is unreachable in the
  // UI — 200 covers any realistic conversation, where the default of 50 visibly cut history off.
  const res = await apiFetch<{ data?: Message[]; messages?: Message[] } | Message[]>(
    `/v1/spaces/${spaceId}/sessions/${sessionId}/messages?limit=200`,
    { session }
  );
  if (Array.isArray(res)) return res;
  return res.data ?? res.messages ?? [];
}

export const MESSAGE_PAGE = 200;

/** D04.M2.2: the page of messages just before `beforeId`, oldest first. */
export async function getEarlierMessages(spaceId: string, sessionId: string, beforeId: string, session: SessionCredentials): Promise<Message[]> {
  const res = await apiFetch<{ data?: Message[]; messages?: Message[] } | Message[]>(
    `/v1/spaces/${spaceId}/sessions/${sessionId}/messages?limit=${MESSAGE_PAGE}&before_id=${encodeURIComponent(beforeId)}`,
    { session }
  );
  if (Array.isArray(res)) return res;
  return res.data ?? res.messages ?? [];
}

/**
 * Truncate a session's transcript from `fromMessageId` onward (that message included).
 *
 * Editing your last message is a re-ask, and a re-ask should REPLACE the exchange it corrects.
 * Without this the client dropped the old pair from its own array while the server kept it, so
 * the correction looked clean until a reload re-read the transcript and rendered both versions.
 * Best-effort by design: the caller re-asks either way, since losing the new question to a failed
 * cleanup would be worse than briefly showing a stale one.
 */
export async function truncateMessagesFrom(
  spaceId: string,
  sessionId: string,
  fromMessageId: string,
  session: SessionCredentials
): Promise<{ deleted: number }> {
  return apiFetch<{ deleted: number }>(
    `/v1/spaces/${spaceId}/sessions/${sessionId}/messages?from=${encodeURIComponent(fromMessageId)}`,
    { method: "DELETE", session }
  );
}

/** Model switcher options for one send — both optional, both already validated server-side
 *  against billing-core's ALLOWED_MODELS/MODEL_CAPABILITIES; an invalid pairing 400s rather than
 *  silently running a different config than the user chose. */
export interface RunModelOptions {
  /** Spec P32.01: switches Deep Solve on for this one message, with this many credits. */
  deepSolveBudget?: number;
  model?: string;
  reasoningEffort?: string;
  /** The escalation-budget dial (billing-core's EffortLevel — "low"/"medium"/"high"/"ultra") —
   *  caps which model any work THIS run delegates (a sub-agent spawn, a consult) is allowed to
   *  use, independent of reasoningEffort (which only tunes the active model's own thinking
   *  depth). Validated server-side against the resolved model before use. */
  effort?: string;
  /** Speed tier (billing-core's SpeedLevel). Faster tiers use pricier providers and bill at their
   *  multiplier; omitted or "standard" means the cheapest reliable providers. */
  speed?: string;
  /** A temporary chat: the bot neither reads nor saves memory. */
  temporary?: boolean;
  /** Which project agent (a bare or `${spaceId}:` composite agent_definition id) should handle
   *  this run — the project thread agent switcher's own selection. Omitted for an assistant
   *  session (no second agent to pick) or when the default binding is fine. */
  agentDefinitionId?: string;
  /** The project this run's thread lives in, when there is one — see workspacePrefix() on the
   *  agents worker. Without this the backend can't tell a project thread's run apart from the
   *  Space Assistant's, so EVERY tool a project agent calls (r2-workspace, file-manager, KB,
   *  Memory OS, the project journal, lock) silently falls back to the space-wide scope instead
   *  of this thread's own project — a file the AI creates lands in the wrong workspace, and a
   *  file the person already uploaded (which the upload route DOES scope correctly) becomes
   *  unreadable to the AI, which is looking in the wrong place. Omitted for an assistant session,
   *  which is deliberately space-wide. */
  projectId?: string;
  /** Names of the exact session uploads attached to this turn. The server reconstructs and
   *  authorizes their workspace keys; browser-supplied storage keys are never trusted. */
  uploadNames?: string[];
}

/** Persists just the user's message (no agent run) — used by group threads, where mentionRun
 *  decides which bots reply. Same idempotency/retry behaviour as sendMessage's first half. */
export async function postUserMessage(spaceId: string, sessionId: string, content: string, session: SessionCredentials, clientMessageId: string = crypto.randomUUID()): Promise<Message> {
  return apiFetch<Message>(`/v1/spaces/${spaceId}/sessions/${sessionId}/messages`, {
    method: "POST",
    body: JSON.stringify({ role: "user", content, client_message_id: clientMessageId }),
    session,
    timeoutMs: 30_000,
    retries: 2,
  });
}

export interface MentionRunResult {
  dispatched: Array<{ agent_id: string; final_answer: string | null; error?: string; status: number }>;
  mentioned_count: number;
  group_chain_id?: string;
  originator_user_id?: string;
  reply_count?: number;
  chain_limit_reached?: boolean;
  message?: string;
}

/** Group threads: mentioned members reply; with no mention every member replies in turn.
 *  Replies are persisted server-side as assistant messages carrying agent_id. */
export async function mentionRun(
  spaceId: string,
  sessionId: string,
  input: { text: string; project_id: string; thread_id: string },
  session: SessionCredentials,
): Promise<MentionRunResult> {
  return apiFetch<MentionRunResult>(`/v1/spaces/${spaceId}/sessions/${sessionId}/agent/mention-run`, {
    method: "POST",
    body: JSON.stringify(input),
    session,
    timeoutMs: 300_000,
  });
}

export interface SendControl {
  /** The outbox entry's key, so a resend of the same message is not saved twice. */
  clientMessageId?: string;
  onPosted?: (message: Message) => void;
  /** Called just before the run start. */
  beforeRun?: () => void;
}

/** Persists the user's message, then kicks off an agent run.
 *  `onRetry`, when given, is called on every transient-failure retry attempt (network hiccup or
 *  a 5xx/429 from the gateway) — the caller's hook for showing "Request failed, retrying (x/10)…"
 *  instead of a multi-second silent stall or an immediate, unnecessary error. */
export async function sendMessage(
  spaceId: string,
  sessionId: string,
  content: string,
  session: SessionCredentials,
  modelOptions?: RunModelOptions,
  onRetry?: (attempt: number, max: number) => void,
  control: SendControl = {}
): Promise<{ userMessage: Message; agentRunId: string }> {
  // Minted ONCE, outside the retry loop inside apiFetch, so every retry of this same send carries
  // the same key. apiFetch retries a POST on a network-level throw or a 5xx/429 — and neither
  // proves the server didn't already commit the row (a reset connection or a response lost on the
  // way back both throw here while the write succeeded). Without this the retry wrote a second
  // identical message: invisible live, since the client only renders the one response it finally
  // got, and plainly visible the moment you reload. SpaceDO dedupes on (session_id, this).
  const clientMessageId = control.clientMessageId ?? crypto.randomUUID();
  const userMessage = await apiFetch<Message>(`/v1/spaces/${spaceId}/sessions/${sessionId}/messages`, {
    method: "POST",
    body: JSON.stringify({ role: "user", content, client_message_id: clientMessageId }),
    session,
    // The 10 s default aborted sends behind a slow first request ("The server didn't confirm this
    // change"). client_message_id makes retries safe, so allow a longer wait and two retries.
    timeoutMs: 30_000,
    retries: 2,
    ...(onRetry ? { onRetry } : {}),
  });
  control.onPosted?.(userMessage);
  control.beforeRun?.();
  // §A1.17 Phase Q: pass `goal` explicitly (the message just persisted above) — the backend
  // will still derive it from the session's latest user message if this is ever omitted, but
  // sending it directly avoids that extra round trip on every single message.
  const agentRun = await apiFetch<{ id?: string; run_id?: string; task_id?: string }>(
    `/v1/spaces/${spaceId}/sessions/${sessionId}/agent/run`,
    {
      method: "POST",
      body: JSON.stringify({
        session_id: sessionId,
        goal: content,
        // The server starts one run per key, so sending this message again cannot start a second one.
        client_message_id: clientMessageId,
        ...(modelOptions?.model ? { model: modelOptions.model } : {}),
        ...(modelOptions?.reasoningEffort ? { reasoning_effort: modelOptions.reasoningEffort } : {}),
        ...(modelOptions?.effort ? { effort: modelOptions.effort } : {}),
        ...(modelOptions?.speed && modelOptions.speed !== "standard" ? { speed: modelOptions.speed } : {}),
        ...(modelOptions?.agentDefinitionId ? { agent_definition_id: modelOptions.agentDefinitionId } : {}),
        ...(modelOptions?.projectId ? { project_id: modelOptions.projectId } : {}),
        ...(modelOptions?.uploadNames?.length ? { upload_names: modelOptions.uploadNames } : {}),
        ...(modelOptions?.temporary ? { memory: "off" } : {}),
        ...(modelOptions?.deepSolveBudget ? { deep_solve_budget: modelOptions.deepSolveBudget } : {}),
        // Tools the open micro-app declared; the bot may call them as app.<name>.
        ...(activeAppTools() ?? {}),
      }),
      session,
      // Starting a run can take well over the 10 s default while the planner admits the model and
      // plans; aborting at 10 s cancelled real runs ("server didn't confirm"). No retry here: the outbox
      // sends it again under the same key.
      timeoutMs: 120_000,
      retries: 0,
    }
  );
  return { userMessage, agentRunId: agentRun.id ?? agentRun.run_id ?? agentRun.task_id ?? "" };
}

/** Mint a short-lived (60s) single-use stream ticket, then build a stream URL that carries
 *  the ticket instead of the raw nps_ session token — keeps long-lived credentials out of
 *  CF access logs, proxy logs, and browser history. Falls back to the legacy ?session_token=
 *  path if the ticket endpoint is unreachable (e.g. during tests). */
export async function getStreamUrl(spaceId: string, sessionId: string, runId: string, session: SessionCredentials): Promise<string> {
  try {
    const ticket = await apiFetch<{ ticket: string }>(
      `/v1/spaces/${spaceId}/sessions/stream-ticket`,
      { method: "POST", body: JSON.stringify({}), session }
    );
    const params = new URLSearchParams({ stream_ticket: ticket.ticket, end_user_id: session.endUserId });
    return `${API_URL}/v1/spaces/${spaceId}/sessions/${sessionId}/agent/runs/${runId}/stream?${params.toString()}`;
  } catch {
    if (session.sessionToken === "cookie") throw new Error("Stream authorization is temporarily unavailable");
    // Legacy fallback: raw session token in URL (logged but functional — used during local dev).
    const params = new URLSearchParams({ session_token: session.sessionToken, end_user_id: session.endUserId });
    return `${API_URL}/v1/spaces/${spaceId}/sessions/${sessionId}/agent/runs/${runId}/stream?${params.toString()}`;
  }
}

/**
 * Is anything still running in this conversation?
 *
 * The in-flight run used to be tracked in sessionStorage, which is per-tab by construction — so
 * closing the tab meant the run carried on with nobody watching, and reopening showed a silent
 * transcript with no sign the agent was still working. The server knows, so ask it: this works
 * from a new tab, a different browser, or another device.
 *
 * Returns the steps and partial answer accumulated so far alongside the id, so the caller can
 * paint what it missed immediately and then continue live, rather than starting from blank.
 */
export async function getActiveRun(
  spaceId: string,
  sessionId: string,
  session: SessionCredentials
): Promise<{ active: boolean; run_id?: string; latest_run_id?: string; live_steps?: LiveRunStep[]; partial_answer?: string }> {
  return apiFetch(`/v1/spaces/${spaceId}/sessions/${sessionId}/agent/active-run`, { session });
}

/**
 * Ask a run to stop.
 *
 * Cooperative cancellation persists a stop request and aborts the active operation signal. The
 * worker checks the request at step boundaries; an in-flight external effect may have completed
 * before interruption, so callers must inspect the final task/run record before retrying.
 */
export async function cancelRun(
  spaceId: string,
  sessionId: string,
  runId: string,
  session: SessionCredentials
): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/sessions/${sessionId}/agent/runs/${runId}/cancel`, {
    method: "POST",
    session,
  });
}

/** Polling fallback for environments without SSE. `onRetry` — see sendMessage's own doc. */
export async function pollRun(
  spaceId: string,
  sessionId: string,
  runId: string,
  session: SessionCredentials,
  onRetry?: (attempt: number, max: number) => void
): Promise<AgentRun> {
  const res = await apiFetch<{ id: string; status: string; final_answer?: string; partial_answer?: string; error?: string; error_code?: string; live_steps?: LiveRunStep[]; pending_approval?: RunPendingApproval; pending_question?: RunPendingApproval; deferred_approvals?: RunPendingApproval[] }>(
    `/v1/spaces/${spaceId}/sessions/${sessionId}/agent/runs/${runId}`,
    { session, ...(onRetry ? { onRetry } : {}) }
  );
  return {
    id: res.id,
    status: (res.status as AgentRun["status"]) ?? "running",
    ...(res.final_answer !== undefined ? { final_answer: res.final_answer } : {}),
    ...(res.partial_answer !== undefined ? { partial_answer: res.partial_answer } : {}),
    ...(res.error !== undefined ? { error: res.error } : {}),
    ...(res.error_code !== undefined ? { error_code: res.error_code } : {}),
    ...(res.live_steps ? { live_steps: res.live_steps } : {}),
    ...(res.pending_approval ? { pending_approval: res.pending_approval } : {}),
    ...(res.pending_question ? { pending_question: res.pending_question } : {}),
    ...(res.deferred_approvals?.length ? { deferred_approvals: res.deferred_approvals } : {}),
  };
}

export interface TaskStopReceipt {
  id: string;
  task_id: string;
  action: string;
  requested_by: string;
  requested_at: string | number;
  outcome: "stopped" | "already_terminal" | "uncertain" | string;
  detail: string;
}

export interface DurableAgentTask {
  task_id: string;
  space_id: string;
  session_id: string;
  project_id?: string | null;
  status: "queued" | "processing" | "awaiting_approval" | "complete" | "failed" | string;
  result: unknown;
  error: string | null;
  created_at: string;
  /** Elapsed wall time; includes time spent waiting for user approval. */
  elapsed_ms?: number;
  /** Most recent operator stop receipt for this task (MS-07); omitted when none exists. */
  latest_control_receipt?: TaskStopReceipt;
  recovery?: {
    state: "checkpoint_available" | "no_durable_checkpoint" | "scope_mismatch" | "journal_unavailable";
    workflow_status?: string;
    checkpoint?: { sequence: number; step_name: string; recorded_at: number; artifact_sha256_prefix: string; artifact_bytes: number; stale: boolean };
    limitations: string[];
  };
  /** Content-free aggregate; safe to show in a project-wide task list. */
  coordination_summary?: {
    graph_count: number;
    task_count: number;
    statuses: { pending: number; running: number; cancelling?: number; cancelled?: number; verifying?: number; completed: number; failed: number; blocked: number; needs_review: number };
    escalation_count: number;
    fixer_count: number;
    shadow_review_count?: number;
    shadow_uncertain_count?: number;
    verification_passed_count?: number;
    verification_failed_count?: number;
    verification_review_count?: number;
    dispatch_blocked_count?: number;
    decision_budget?: { reserved_credits: number; settled_credits: number; uncertain_calls: number };
    runtime_workers?: Array<{ graph_id?: string; task_id: string; status: "waiting" | "assigned" | "running" | "completed" | "failed" | "cancelled"; verification_status?: "not_required" | "verifying" | "passed" | "failed" | "uncertain" | "review"; capability?: string; queue_position?: number; queue_wait_ms?: number; assigned_at_ms?: number; started_at_ms?: number; execution_ms?: number }>;
  };
  expires_at: string;
}

/** List durable background runs for one authorized conversation. */
export async function listDurableTasks(spaceId: string, session: SessionCredentials, scope: { sessionId?: string | null | undefined; projectId?: string | null | undefined }, cursor?: string | null) {
  const query = new URLSearchParams();
  if (scope.sessionId) query.set("session_id", scope.sessionId);
  if (scope.projectId) query.set("project_id", scope.projectId);
  if (cursor) query.set("cursor", cursor);
  return apiFetch<{ tasks: DurableAgentTask[]; has_more: boolean; next_cursor: string | null }>(`/v1/spaces/${encodeURIComponent(spaceId)}/durable-tasks?${query}`, { session, cache: "no-store" });
}

/** Stop a Project task (owner/admin or Project owner; enforced by the Agents worker). */
export async function stopProjectTask(spaceId: string, projectId: string, taskId: string, session: SessionCredentials) {
  return apiFetch<{ task_id: string; project_id: string; outcome: "stopped" | "already_terminal" | "uncertain"; status: string; receipt: TaskStopReceipt }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/task-stop`,
    { method: "POST", session, body: JSON.stringify({ task_id: taskId }) });
}

/** D08b.M3.i: one of the signed-in person's open task browsers in this Space. */
export interface LiveBrowserSession {
  id: string;
  url: string;
  title: string;
  engine: "kitesurf" | "chromium";
  control: "agent" | "user";
  agent_id: string;
  run_id: string;
  updated_at: number;
  expires_at: number;
}

export interface LiveBrowserLink {
  url: string;
  mode: "watch" | "control";
  readonly: boolean;
  engine: "chromium";
  expires_at: number;
  session_expires_at?: number;
  promoted?: boolean;
  escalation_reason?: string;
}

/** The person's open task browsers in this Space, newest first. */
export async function listLiveBrowsers(spaceId: string, sessionId: string, session: SessionCredentials): Promise<{ sessions: LiveBrowserSession[]; configured?: boolean }> {
  return apiFetch(`/v1/spaces/${spaceId}/sessions/${encodeURIComponent(sessionId)}/agent/browser-live`, { session, retries: 0 });
}

/** Watch (read-only), take control, or hand back one browser. A watch or control answer carries a
 *  signed live view link: show it in this person's own browser only, never store or send it. */
export async function liveBrowserAction(spaceId: string, sessionId: string, id: string, action: "watch" | "control" | "handback", session: SessionCredentials): Promise<{ ok?: boolean; live_view?: LiveBrowserLink; error_code?: string }> {
  return apiFetch(`/v1/spaces/${spaceId}/sessions/${encodeURIComponent(sessionId)}/agent/browser-live`, { session, method: "POST", body: JSON.stringify({ id, action }), retries: 0, timeoutMs: 60_000 });
}

/** A past run for Replay: its own steps, its helpers' steps, and who decided what it asked. */
export interface RunRecord {
  trace: LiveRunStep[];
  helpers?: Array<{ id: string; goal: string; trace: LiveRunStep[] }>;
  approvals?: Array<{ action: string; status: string; at: string | null; by: string | null }>;
}
export function getAgentRunRecord(spaceId: string, sessionId: string, runId: string, session: SessionCredentials): Promise<RunRecord> {
  return apiFetch<RunRecord>(`/v1/spaces/${spaceId}/sessions/${sessionId}/agent/runs/${runId}/trace`, { session });
}

/** Spec P32.11: this chat's latest Deep Solve tree. */
export interface DeepSolveNode { id: string; parentId: string | null; level: number; goal: string; state: "waiting" | "working" | "needs_you" | "done" | "failed" | "stopped"; allotMicros: number; spentMicros: number }
export interface DeepSolveTree { budgetMicros: number; usedMicros: number; stopped: boolean; nodes: DeepSolveNode[] }
export async function getDeepSolve(spaceId: string, sessionId: string, session: SessionCredentials, stop = false): Promise<DeepSolveTree | null> {
  const result = await apiFetch<{ tree: DeepSolveTree | null }>(`/v1/spaces/${spaceId}/sessions/${sessionId}/deep-solve${stop ? "/stop" : ""}`, { method: stop ? "POST" : "GET", session });
  return result.tree;
}
