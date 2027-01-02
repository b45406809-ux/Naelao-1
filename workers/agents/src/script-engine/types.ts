/**
 * Script-First Agent Engine — core types.
 *
 * Authoritative source: original spec, bottom appendix "Script-First General Agent
 * Architecture" (byte ~6672k). This appendix OVERRIDES the early ReAct/hardcoded-tools
 * framing of NaelaoAgentDO. See docs/spec-appendix/A1-script-agents-and-space-assistants.md
 * §A1.7 and CLAUDE.md CURRENT DIRECTION #8.
 *
 * The agent's entire tool surface is six operations:
 *   script.create / read / update / delete / find / run
 * Every capability (browser, filesystem, API, container, comms, MCP) is a SCRIPT in a
 * library, not a built-in tool. The loop is:
 *   OBSERVE → FINGERPRINT → FIND → GATE → EXECUTE → VERIFY → DISTILL
 */

import type { WidgetHostEvent } from "@naelao/agent-sdk";

/** Execution tier a script declares (the orchestrator routes script.run by this). */
export type ExecutionTier = 1 | 2 | 3 | 4 | 5 | 6;

/** Domains an observe/action script can target. Open-ended by design. */
export type ScriptDomain =
  | "browser"
  | "filesystem"
  | "api"
  | "container"
  | "comms"
  | "compute"
  | "knowledge"
  | "orchestration"
  | string;

/** A single parameter the script accepts. */
export interface ScriptParameter {
  name: string;
  type: string;
  description: string;
  required: boolean;
  default?: unknown;
}

/**
 * One recorded run of a stored skill (see `ScriptMetadata.recent_outcomes`). The error is kept
 * on failures only, truncated — it is the input a repair is aimed at, not a log line.
 */
export interface SkillOutcome {
  ok: boolean;
  at: number;
  error?: string;
}

/** A successful demonstration captured from the reasoning loop and suitable for compilation. */
export interface DemonstrationStep {
  name: string;
  params: Record<string, unknown>;
  output?: unknown;
  ok?: boolean;
}

export type VideoSkillAction =
  | { type: "NAVIGATE"; url: string }
  | { type: "CLICK"; selector?: string; target?: {role:string;name:string} }
  | { type: "TYPE"; selector?: string; target?: {role:string;name:string}; value?: string; parameter?: string }
  | { type: "EXTRACT"; selector: string; as: string }
  | { type: "BASH"; command: string }
  | { type: "ASSERT"; selector?: string; target?: {role:string;name:string}; text?: string };

/** Recency verdict for a stored skill. Derived in skill-health.ts (all the logic lives there;
 *  the shape lives here so `FindCandidate` can carry it without a circular import). */
export type SkillHealthState = "unproven" | "proven" | "degrading" | "broken";

export interface SkillHealth {
  state: SkillHealthState;
  /** Failures at the head of the recent window — the streak, which is what actually predicts
   *  the next run. */
  consecutive_failures: number;
  recent_runs: number;
  recent_failures: number;
  /** The most recent failure's error, when there is one. What a repair is aimed at. */
  last_error?: string;
  /** One sentence written for the model, not for a dashboard. */
  recommendation: string;
}

/** Why and how a version came to be (one entry per version in patch_history). */
export interface PatchRecord {
  version: number;
  created_at: number;
  patch_type:
    | "initial"
    | "minor_fix"
    | "re_derivation"
    | "split"
    | "failed_patch";
  reason: string;
  fingerprint_before?: string;
  fingerprint_after?: string;
  success_count_at_patch: number;
  failure_count_at_patch: number;
}

/**
 * Full metadata stored alongside a script's code (spec §4.1).
 * Persisted as SCRIPT.md (human + JSON front-matter) in R2; the JSON form is the source
 * of truth the engine reads.
 */
export interface ScriptMetadata {
  // Identity
  name: string;
  version: number;
  domain: ScriptDomain;

  // Retrieval
  description: string;
  /** Context-disclosure class for role-scoped skill discovery. This is metadata only: it never
   * grants tools or runtime authority. Missing legacy values default to WORKER_EXECUTION. */
  role_target?: "PLANNER_ORCHESTRATION" | "WORKER_EXECUTION";
  /** Optional human/FDE-authored Markdown manual. Kept separate from executable code so
   * progressive TOC/section reads never pretend TypeScript comments are an SOP. */
  manual_markdown?: string;
  /** Embedding of description + code summary (for script.find ANN search). */
  embedding_vector?: number[];
  tags: string[];

  // Preconditions
  /** JSON-schema-like shape the OBSERVE snapshot must satisfy for this script to apply. */
  fingerprint_schema: Record<string, unknown>;
  preconditions: string[];

  // Parameters
  parameters: ScriptParameter[];

  // Dependencies (skill graph)
  calls: string[];
  requires_tier: ExecutionTier;
  /**
   * §A1.17 Phase J: "isolate" (default) executes synchronously in the Tier 2-5 runner and
   * blocks the calling script.run for the result. "workflow" dispatches to a durable CF
   * Workflow instance instead (step retries, survives restarts, can run for hours/days) and
   * returns immediately with a workflow id to poll — for long-running/cron automations that
   * must not hold an isolate or a DO awake the whole time. Orthogonal to requires_tier (which
   * still governs what the eventual execution is allowed to do).
   */
  runtime?: "isolate" | "workflow";
  code_capabilities?: string[];
  code_language?: "javascript" | "typescript" | "python";
  /**
   * Legacy installation image pin. For Project work, an image-tagged script must also carry its
   * active installation ID and is routed through the Project main runtime only when that exact
   * pin is owner-selected with extension.native_execute. Projectless execution retains the
   * installation-scoped route.
   */
  container_image?: string;
  container_installation_id?: string;

  // Required credentials (resolved via credentials worker before L1 execution; A1.1)
  required_credentials?: string[];

  // Health
  success_count: number;
  failure_count: number;
  patch_history: PatchRecord[];
  /** Derived signal in [0,1]; gates L1 candidacy and sorts script.find results. */
  stability_score: number;
  /**
   * Bounded rolling window of the most recent runs, newest first (see skill-health.ts).
   * `stability_score` is a lifetime ratio and cannot express recency — 20 successes and 4
   * failures scores the same whether those failures are spread over a year or are the last
   * four in a row. This is what makes "failed its last three runs, and here is what it said"
   * knowable, which is the difference between demoting a skill and repairing it.
   * Optional: absent on scripts written before this existed, which read as unproven.
   */
  recent_outcomes?: SkillOutcome[];

  // Provenance
  /** "prebuilt" = bundled platform script; "distilled" = authored by an agent at L4;
   *  "authored" = installed by a builder/space. */
  origin: "prebuilt" | "distilled" | "authored";
  created_at: number;
  updated_at: number;
}

/** A script as stored: metadata + code. Prebuilt scripts carry a handler instead of code. */
export interface StoredScript {
  metadata: ScriptMetadata;
  /** TypeScript/JS source for tiered execution (agent-distilled / authored scripts). */
  code?: string;
}

/** Environment observation snapshot (spec §9). The `fingerprint` is the gating hash. */
export interface ObserveSnapshot {
  type: ScriptDomain;
  timestamp: number;
  /** Deterministic hash of the state properties that matter for script validity. */
  fingerprint: string;
  /** Arbitrary domain-specific fields (dom_hash, file_mtimes, schema_hash, …). */
  [field: string]: unknown;
}

/** Result of running a script at any tier. */
export interface ScriptRunResult {
  ok: boolean;
  /** Script return value (JSON-serializable). */
  output?: unknown;
  error?: string;
  tier: ExecutionTier;
  /** Runtime receipt. `tier` remains for backwards compatibility; these fields describe what
   * actually ran after invisible pre-flight promotion/fallback. */
  actual_tier?: ExecutionTier;
  engine?: "sqlite_fs" | "isolate" | "workflow" | "kitesurf" | "chromium" | "container";
  capability_error?: { code: string; capability?: string; required_tier?: ExecutionTier };
  runtime_receipt?: { execution_id: string; code_digest?: string; backend: string; wall_ms: number; cpu_ms?: number; memory_limit_mb?: number; output_bytes?: number; cost_usd?: number; cost_source: "provider" | "unreported" };
  /** Captured public-channel replies; emitted only by the restricted channel handler runner. */
  channel_replies?: string[];
  channel_answers?: Array<{ question: string; attachmentIds?: string[] }>;
  /** A guest's bounded update is persisted only after confirmed outbound delivery. */
  channel_session_update?: unknown;
  /** One row the handler asked to save, for a channel that declares `saves`. Unchecked until the host filters it. */
  channel_save?: Record<string, unknown>;
  /** Named opaque session records are persisted only after confirmed outbound delivery. */
  channel_session_updates?: Array<{ sessionId: string; value: unknown }>;
  /** Milliseconds of wall-clock execution. */
  duration_ms: number;
  /** Reasoning-model tokens consumed by this run (0 for pure script execution). */
  tokens_used: number;
  /** Artifact Git snapshot created by this tool invocation, when it mutated the workspace. */
  commit_oid?: string;
  /** Directional breakdown of tokens_used, when the reasoner reported it — lets the host
   *  compute a real per-model USD/credit cost (input and output are priced differently).
   *  Absent for pure script execution, where tokens_used is already 0. */
  input_tokens?: number;
  output_tokens?: number;
  cached_input_tokens?: number;
  /** Sum of provider-reported USD charges for those tokens; absent when any call did not report one. */
  cost_usd?: number | undefined;
  /** Set when at least one billed call reported no cost, so token prices must be used instead. */
  cost_unknown?: boolean;
  /** OpenRouter generation IDs preserved for calls whose usage.cost needs deferred reconciliation. */
  provider_generation_ids?: string[];
  /** Growth-layer "click Install" onboarding (mcp-connector.ts's resolveServerId): set when the
   *  op failed because a KNOWN catalogue connector isn't connected for this space yet — lets the
   *  reasoning loop's answer name the exact app to install instead of a bare "not found" error,
   *  and gives a future UI a structured signal to render a Connect action from (not just prose). */
  needs_connector?: boolean;
  connector_id?: string;
  connector_name?: string;
  /**
   * Who authored `error`: the MODEL (its own `give_up` reason, in its own words) or the
   * infrastructure around it (a gateway 429, a thrown exception, a budget gate).
   *
   * Load-bearing for the proactive loop, and found the hard way. A model that stops and explains
   * itself is describing a situation; it is not itself evidence that the situation is real. When
   * its prose was fed to classifyFailure like any other error string, a give_up that merely
   * MENTIONED running out of allowance was classified `quota_exhausted` — a kind whose whole
   * meaning is "this clears on its own, do not retry." The next wake-up's brief then told the
   * assistant its quota was spent, so it gave up again, and that give_up was classified the same
   * way. One genuine outage poisoned every future wake-up, permanently, long after capacity
   * returned — observed live: an assistant running fine on a completely different provider
   * refused to work because of a Workers AI failure from the previous day.
   */
  failure_origin?: "model" | "infrastructure";
  /** D19.8.3: the producer's stable error code. Read before any free-text classification. */
  error_code?: string;
}

/** A candidate returned by script.find. */
export interface FindCandidate {
  name: string;
  metadata: ScriptMetadata;
  semantic_similarity: number;
  /**
   * stability_score × semantic_similarity — "is this skill about the right thing?", with no
   * recency judgment folded in. The GATE tests THIS against the confidence floor, because a
   * broken skill is still the relevant one: reading it as "nothing found" would send the agent
   * off to write a second skill for a job it already has one for, instead of fixing that one.
   */
  relevance: number;
  /** relevance × health multiplier — "and can I trust it as it stands?". The sort key, so
   *  anything that actually works out-ranks something that has been failing. */
  confidence: number;
  /**
   * Recency verdict derived from `metadata.recent_outcomes` (skill-health.ts). Carried on the
   * candidate so the GATE can refuse to auto-run something broken and the reasoner can see WHY
   * — without either re-deriving it from raw counters.
   */
  health?: SkillHealth;
}

/** Escalation level chosen by GATE (spec §5). */
export type EscalationLevel = "L1" | "L2" | "L3" | "L4";

/** Outcome of one OBSERVE→…→DISTILL pass. */
/**
 * One structured step of a run's execution — the persisted counterpart to `notes: string[]`
 * (which stays as a human-readable log line, unchanged). Phase HX1: this is what makes a run's
 * timing/tokens/tier/outcome queryable per-step (a builder trace view, and the input SkillOpt-
 * style skill evolution mines for consensus failure attributes), instead of only living in the
 * ephemeral response body.
 */
export interface TraceStep {
  seq: number;
  /** "observe" | "find" | "gate" | "reason" | "run" | "answer" | "give_up" */
  phase: string;
  /** Script name, when the step concerns one (find top candidate, reason decision, run). */
  name?: string | undefined;
  tier?: number | undefined;
  duration_ms?: number | undefined;
  tokens?: number | undefined;
  input_tokens?: number | undefined;
  output_tokens?: number | undefined;
  cached_input_tokens?: number | undefined;
  usage_source?: "provider" | undefined;
  /** For a "reason" step: the model asked, the upstream provider that served it, the provider-reported
   *  charge and the time to the first streamed token. Each is absent when not reported. */
  model?: string | undefined;
  provider?: string | undefined;
  cost_usd?: number | undefined;
  ttft_ms?: number | undefined;
  /** The code a failed step carried, when it carried one. */
  error_code?: string | undefined;
  /** What the step read: "outside" (someone else can write it), "private", or both (P30.01, 29.1). */
  marks?: string | undefined;
  ok?: boolean | undefined;
  detail?: string | undefined;
  /** A reasoning-capable model's own chain-of-thought for this "reason" step, when the model
   *  returned one — see billing-core's MODEL_CAPABILITIES doc header for which models this
   *  applies to. Rendered as a collapsed "Thoughts" block a user can expand, distinct from
   *  `detail` (which stays a short label like the chosen action). */
  thinking?: string | undefined;
  /** The live STATUS for this step's action — the model's own `doing` parameter, e.g. "Checking
   *  what's already in your store". Rendered beside the action while it runs and REPLACED by the
   *  next action's own, so a run of tool calls shows one status line rather than one per call.
   *  See GatewayReasoner.lastNarration. Distinct from `thinking` (collapsed internal reasoning)
   *  and from `message` (a real, permanent message — see below). */
  narration?: string | undefined;
  /** A real MESSAGE the model chose to write to the person on this step — its optional `say`
   *  parameter. Unlike `narration` this is never replaced: it renders as its own line in the
   *  conversation, in order, and a run reads as message → tool calls → message → tool calls
   *  (Claude Code's own shape). Present only on turns where the model judged one was warranted,
   *  which is what keeps a long run readable. See GatewayReasoner.lastMessage. */
  message?: string | undefined;
  /** For a "run" phase step: the exact arguments the tool was called with — what lets an
   *  expanded tool call show the real command, not just a duration. Attached at both the "begin"
   *  checkpoint (before the call resolves) and the "complete" one (unchanged). */
  params?: unknown;
  /** For a "run" phase step that succeeded: a size-capped, stringified view of the tool's raw
   *  return value (see loop.ts's `formatToolOutput`). A failed call's outcome lives in `detail`/
   *  `error` instead — this is only ever set on success. */
  output?: string | undefined;
  /** Immutable Artifact Git snapshot produced by this mutating tool turn. */
  commit_oid?: string | undefined;
  /** Date.now() at the moment the step was recorded. */
  ts: number;
}

/**
 * A live progress checkpoint — a TraceStep before it has a place in the trace, plus the two fields
 * that only make sense WHILE something is happening and are therefore never persisted.
 *
 * The distinction matters: `TraceStep` is the durable record of what a run did, read back long
 * after the fact from `run_traces`. This is the transient view of a run in flight, and it carries
 * text that is still growing — so a consumer has to know whether what it is holding is finished.
 */
export type LiveCheckpoint = Omit<TraceStep, "seq" | "ts"> & {
  /**
   * This checkpoint UPDATES the step already in flight rather than describing a new one — the
   * model is mid-sentence and this is the sentence so far. A consumer replaces its current step
   * in place instead of appending, or a single reasoning turn would produce dozens of rows.
   */
  partial?: boolean | undefined;
  /**
   * The final answer as it is being written, for a turn where the model chose to answer.
   *
   * Kept apart from `narration` because the two end up in different places on screen: narration is
   * a line inside the activity sequence, whereas this becomes the assistant's actual reply bubble.
   * Merging them would print the answer twice.
   */
  answer_preview?: string | undefined;
};

export interface LoopResult {
  /** Terminal orchestration state when safety policy, rather than execution, stops the run. */
  status?: "BLOCKED_AWAITING_HUMAN";
  deliberation_round?: number;
  level: EscalationLevel;
  script_name?: string;
  result?: ScriptRunResult;
  /** Set when a new/patched script was produced and queued for async compile. */
  distilled_script?: string;
  notes: string[];
  /** Structured per-phase/per-script.run trace (Phase HX1) — same run, richer than `notes`. */
  trace: TraceStep[];
  /**
   * Set only when the run stopped because a gated action is waiting on a human. This is NOT a
   * failure and must never be rendered as one: the work is intact, paused at the point just
   * before the gated action, and resumable once someone answers. `steps_completed` is what the
   * run had already done, carried so a resume can hand it back to the model rather than
   * re-deriving (or worse, re-executing) it.
   */
  pending_approval?: {
    approval_id: string;
    action_name: string;
    params: Record<string, unknown>;
    expires_at?: number;
    steps_completed: Array<{
      name: string;
      params: Record<string, unknown>;
      ok: boolean;
      output?: unknown;
      error?: string;
    }>;
  };
  /** Set when the planner asked the person a question and the run is waiting for the answer. */
  pending_question?: {
    question_id: string;
    question: string;
    options?: string[];
    questions?: Array<{ question: string; options?: string[] }>;
    expires_at?: number;
    /** Set when the run is waiting for the person's app to run an app tool (see @naelao/agent-sdk app-tools). */
    app_tool?: { call_id: string; name: string; args: Record<string, unknown>; source: string };
    steps_completed: Array<{
      name: string;
      params: Record<string, unknown>;
      ok: boolean;
      output?: unknown;
      error?: string;
    }>;
  };
  /** A delegated worker is blocked on a clarification for its parent planner. */
  pending_worker_question?: {
    question: string;
    options?: string[];
    steps_completed: Array<{ name: string; params: Record<string, unknown>; ok: boolean; output?: unknown; error?: string }>;
  };
  /**
   * Actions parked mid-run because they need a human, on a run that CARRIED ON around them and
   * finished. Distinct from `pending_approval`, which is the whole run stopping: here the agent
   * did everything else it could, so there is a real answer AND some outstanding work.
   *
   * Blocking on the first thing that needs permission is what makes an agent useless in practice —
   * an assistant with five jobs stops dead on the one that needs a signature and stays stopped
   * until somebody happens to look. Each entry carries its own checkpoint so it resumes alone.
   */
  deferred_approvals?: Array<{
    approval_id: string;
    action_name: string;
    params: Record<string, unknown>;
    expires_at?: number;
    steps_completed: Array<{
      name: string;
      params: Record<string, unknown>;
      ok: boolean;
      output?: unknown;
      error?: string;
    }>;
  }>;
  /**
   * The ungated work this run completed, on EVERY exit — success, failure or exhaustion.
   *
   * A failed run used to hand back an error and nothing else, so the only thing a caller could
   * offer was "start over", which redoes side effects that already happened. With this, a failure
   * is resumable: the caller checkpoints these steps and a Continue picks up from them.
   */
  steps_completed?: Array<{
    name: string;
    params: Record<string, unknown>;
    ok: boolean;
    output?: unknown;
    error?: string;
  }>;
}

// ── Engine bindings (dependency-injected so the engine is testable + DO-agnostic) ──────

/** Embeds text into a vector for script.find. Backed by Workers AI or an external model. */
export interface Embedder {
  embed(text: string): Promise<number[]>;
}

/** Minimal Vectorize surface the engine needs (avoids a hard dep on the CF type). */
export interface VectorIndex {
  upsert(
    vectors: Array<{
      id: string;
      values: number[];
      metadata?: Record<string, unknown>;
    }>
  ): Promise<unknown>;
  query(
    vector: number[],
    opts: {
      topK: number;
      filter?: Record<string, unknown>;
      returnMetadata?: boolean;
    }
  ): Promise<{
    matches: Array<{
      id: string;
      score: number;
      metadata?: Record<string, unknown>;
    }>;
  }>;
  deleteByIds(ids: string[]): Promise<unknown>;
}

/**
 * Runs arbitrary stored script code at a given tier. Injected because the concrete
 * mechanism differs by environment: Dynamic Worker Loader (T2/T3), CF Browser proxy (T4),
 * SandboxDO/Containers (T5). T1 is handled in-process by the R2 store.
 */
export interface TieredCodeRunner {
  run(params: {
    name: string;
    code: string;
    tier: ExecutionTier;
    args: Record<string, unknown>;
    spaceId: string;
    agentId: string;
    /** §A1.17 Phase I: needed so Tier 2-4 isolates can mint a scoped internal token for the
     *  ctx.mcp loopback (mcp-hub is HMAC-gated) without ever exposing the platform secret itself
     *  to the isolate. */
    tenantId: string;
    /** Stable idempotency identity for a host-managed native execution/recovery attempt. */
    executionId?: string;
    runId?: string;
    taskId?: string;
    /** Original human invoker, preserved for user-private connector resolution. */
    userId?: string;
    /** §A1.17 Phase K: which R2 workspace (see workspacePrefix()) a Tier 5 container syncs
     *  files with — project-scoped when set, space-scoped (the Space Assistant) when absent.
     *  Only consumed by Tier 5 today; Tiers 2-4 don't touch a filesystem. */
    projectId?: string;
    /** Installation-scoped image route for Projectless extension work. Project-scoped extension
     *  work uses projectRuntimeInstallationId so it cannot allocate a sidecar beside the main DO. */
    containerImage?: string;
    /** Image pin saved with a stored Project extension script; must still match the active install. */
    projectRuntimeImage?: string;
    /** Host-selected active extension installation whose exact pinned image must already be
     *  selected for the Project main runtime. Never allocates an installation sidecar. */
    projectRuntimeInstallationId?: string;
    containerOptions?: import("@naelao/agent-sdk").Tier6ContainerOptions;
    workspaceBranch?: string;
    /** Coordinator head pinned by the host for a delegated worker runtime materialization. */
    workspaceRevision?: number;
    workspaceManifestHash?: string;
    language?: "javascript" | "typescript" | "python";
    /** Replaces the default Python Worker harness (e.g. the shell `python3` harness with a virtual filesystem). */
    pythonHarness?: string;
    signal?: AbortSignal;
    onOutput?: (output: { stdout: string; stderr: string }) => void;
    /** Explicit invocation grant. Omission grants pure computation, never storage/network/tools. */
    capabilities?: readonly string[];
    installationId?: string;
    grantVersion?: string;
    maxTier?: ExecutionTier;
    limits?: { cpuMs?: number; wallMs?: number; memoryMb?: number; inputBytes?: number; outputBytes?: number };
    dependencies?: readonly { name: string; version: string; sha256: string }[];
  }): Promise<ScriptRunResult>;
  /** Host-only execution entrypoint; it is not registered as a script tool. */
  runChannel?(params: {
    name: string; code: string; args: Record<string, unknown>; tenantId: string; spaceId: string; agentId: string;
    installationId: string; maxConcurrency: number;
    channel: { provider: string; event: { id: string; type: string; occurredAt: string; payload: Readonly<Record<string, unknown>> }; conversation: { id: string }; settings?: { schemaVersion: 1 | 2; revision: number; values: Readonly<Record<string, string | number | boolean>> }; session?: { state: unknown; maxBytes: number }; sessions?: { states: Readonly<Record<string, unknown>>; maxBytes: number }; saves?: { fields: readonly string[] } };
    signal?: AbortSignal; limits?: { cpuMs?: number; wallMs?: number; inputBytes?: number; outputBytes?: number };
  }): Promise<ScriptRunResult>;
}

/**
 * Orchestration hooks the host (NaelaoAgentDO) provides for prebuilt scripts that need
 * platform primitives the engine itself does not own (sub-agents, workflows). Optional —
 * when absent the corresponding prebuilt operations report themselves unavailable.
 */
export interface OrchestrationHooks {
  taskBlackboard?(action: "publish" | "read" | "recipients", input: Record<string, unknown>): Promise<unknown>;
  finalizeWorkspace?(): Promise<import("./task-publication.js").TaskPublication | undefined>;
  executeGoalDag?(objective: string, tasks: import("./prebuilt/goal-planner.js").GoalTask[]): Promise<import("./goal-dag.js").GoalDagJournal>;
  persistGoalTasks?(tasks: Array<{ id: string; title: string; subtask_spec: string; assigned_role: string; worker_tools?: string[]; worker_skills?: string[]; model?: string; file_paths: string[]; dependencies?: string[]; redundancy_group?: string; communication_recipients?: string[]; budget_tokens: number }>): Promise<void>;
  /** Sequential handoff. A successful call transfers the durable turn lock and never returns
   * control to the caller's tool loop. */
  delegateTurn?(params: {
    targetAgentId: string;
    task: string;
    handoverContext?: Record<string, unknown>;
  }): Promise<never>;
  spawnSubAgent?(config: Record<string, unknown>): Promise<{ id: string }>;
  sendToSubAgent?(id: string, task: unknown): Promise<unknown>;
  receiveFromSubAgent?(id: string): Promise<unknown>;
  listSubAgents?():Promise<unknown>;
  terminateSubAgent?(id: string): Promise<void>;
  steerSubAgent?(id:string,command:import("./worker-steering.js").SteeringCommand):Promise<unknown>;
  workflowCreate?(name: string, code: string, options?: { capabilities?: string[] }): Promise<{ id: string }>;
  workflowListExtensions?(): Promise<Array<{ extensionId: string; version: string; installationId: string; scope: "PROJECT_BOUND" | "PROJECT_SHARED";
    status: "active"; workflowRuntime: "Cloudflare Workflows" | null; dependencyPins: Array<{ extensionId: string; version: string; manifestSha256: string }>;
    parts: Array<{ id: string; kind: string }>; workflows: Array<{ id: string; entry: string; toolNames: string[]; workerRoles: Array<{ id?: string; principal?: string; invocation?: string; execution?: string; entry?: string }> }> }>>;
  workflowExtensionSettings?(input: { installationId: string; action: "status" | "propose"; expectedActiveRevision?: number; expectedDraftRevision?: number;
    changes?: Record<string, string | number | boolean> }): Promise<unknown>;
  workflowRun?(name: string, params: Record<string, unknown>, options?: { startKey?: string; installationId?: string; extensionId?: string; detach?: boolean; cleanContext?: boolean; maxContextTokens?: number; contextSources?: string[]; inheritChatHistory?: boolean; workflowClass?: string; budgetKey?: string; budgetCredits?: number; reportTarget?: string; escalationTarget?: string }): Promise<unknown>;
  workflowSchedule?(name: string, cron: string): Promise<{ id: string }>;
  workflowStatus?(id: string): Promise<unknown>;
  workflowCancel?(id: string): Promise<unknown>;
  workflowSignal?(id: string, type: string, payload: unknown): Promise<unknown>;
  workflowRetry?(id: string): Promise<unknown>;
  /**
   * Assistant<->project-agent coordination lane (§A1.18 thread model). Unlike spawnSubAgent
   * (a throwaway, isolated child with no identity of its own), this dispatches to an EXISTING
   * named project agent definition, addressed the same way @mention dispatch does
   * (`{sessionId}:{agentId}`) so the two share the agent's normal per-thread memory/state — the
   * exchange lives in its own subthread (thread_kind='sub_agent', parent_thread_id), hidden by
   * default and expandable in the UI, never mixed into the visible user<->agent transcript.
   */
  consultAgent?(params: {
    agentId: string;
    message: string;
    spaceId: string;
    projectId?: string;
    parentThreadId?: string;
    threadId?: string;
  }): Promise<{
    ok: boolean;
    thread_id?: string;
    session_id?: string;
    reply?: string;
    error?: string;
  }>;
  /**
   * The other half of the §A1.18 thread model: post a message into an EXISTING, visible thread
   * (never a private sub_agent thread) and, unless `respond:false`, dispatch the named agent to
   * reply IN THAT SAME thread — what "chat with an ai inside the thread" looks like from the
   * assistant's side, as opposed to consultAgent's private, hidden coordination channel.
   */
  sendToThread?(params: {
    threadId: string;
    message: string;
    spaceId: string;
    agentId?: string;
    respond?: boolean;
    /** Run the replying agent on a specific model for this one dispatch. Omit to use that
     *  agent's own configured default. Valid ids come from sub-agent's agent.list_models. */
    model?: string;
  }): Promise<{
    ok: boolean;
    session_id?: string;
    reply?: string;
    dispatched: boolean;
    error?: string;
  }>;
  /** Run bounded speculative model candidates on isolated artifact/container branches. */
  modelRace?(params: {
    taskId: string;
    models: string[];
    prompt: string;
    testCommand: string;
    escrowCredits?: number;
  }): Promise<{
    model: string;
    branch: string;
    commitOid?: string;
    attempted: number;
    aborted: number;
  }>;
}

/**
 * §A1.17 Phase J — dispatches a stored script tagged `metadata.runtime === "workflow"` to a
 * durable CF Workflow instance instead of running it synchronously in an isolate. The runner
 * re-resolves the script BY NAME inside the workflow step (the same path a trigger fire or
 * scheduled job already uses — see `fireScriptDirectly`/`agent-do/triggers/fire`), so it never
 * needs to carry code through workflow instance params and a script edited between schedule and
 * fire is picked up automatically, matching the skill library's own versioning semantics.
 */
export interface WorkflowRunner {
  start(params: {
    name: string;
    args: Record<string, unknown>;
    spaceId: string;
    agentId: string;
    tenantId: string;
    projectId?: string;
    airGappedOnly?: boolean;
  }): Promise<{ id: string }>;
  status(
    id: string
  ): Promise<{ status: string; output?: unknown; error?: string }>;
}

// ── Memory OS (spec "Space Assistants — OpenClaw + CF Thinker + Memory OS", byte ~141822) ──
// Layer 3 (Structured Facts) + Layer 5 (Vector DB) of the 6-layer pipeline, implemented as
// NaelaoAgentDO SQLite + Vectorize and injected here the same way codeRunner/hitlGateway are.
// Layers 1 (Workspace/R2) and 2 (Sessions/FTS5) already exist (r2-workspace, messages_fts).

/** A single recalled memory, regardless of which layer it came from. */
export interface MemoryRecallResult {
  id: string;
  layer: "structured_fact" | "episodic" | "semantic";
  text: string;
  /** entity/relation/attribute when layer === "structured_fact". */
  entity?: string;
  relation?: string;
  attribute?: string;
  score: number;
  /** Deterministic query coverage, when a structured-fact adapter can calculate it. */
  relevance_score?: number;
  /** Store-level freshness timestamp; not a repository/workspace revision. */
  source_updated_at?: string;
  /** Effective role rank of the caller for this recall (0 viewer, 1 editor/member, 2 admin, 3 owner). */
  role_rank?: number;
  /** Minimum role rank required by a shared project fact. */
  required_role_rank?: number;
  /** Set once a structured-fact sentry gate admitted this row; later gates pass it through (D05.8.4). */
  gated?: true;
  user_id?: string;
}

/** A Layer 4 (Fabric) entry — a cross-session consolidated summary (spec: Icarus framework). */
export interface FabricEntry {
  id: string;
  sessionId: string;
  summary: string;
  keyInsights: string[];
  /** Relevance to a recallFabric() query in [0,1]; 0 for briefFabric() (no query, just recency). */
  score: number;
  createdAt: number;
  requiredRoleRank?: number;
}

/** A Layer 6 (LLM Wiki) article — an auto-curated concept/entity definition. */
export interface WikiArticle {
  concept: string;
  definition: string;
  relationships: string[];
  updatedAt: number;
  requiredRoleRank?: number;
}

export interface MemoryStore {
  /** Keep a free-text note where the bot's other chats can read it. Only the Space-backed store does. */
  note?(text: string): Promise<void>;
  /**
   * Layer 3: remember a durable fact (entity/relation/attribute triple) OR Layer 5-bound
   * episodic note when entity/relation/attribute are omitted (free-text, scored by
   * `importance` for later promotion to semantic memory).
   */
  remember(entry: {
    userId?: string;
    text: string;
    entity?: string;
    relation?: string;
    attribute?: string;
    /** 0-1; gates promotion to the Vectorize semantic layer. Default 0.5. */
    importance?: number;
  }): Promise<{ id: string }>;
  /** Surgical recall (spec "Pre-Flight Check"): structured facts + episodic + semantic, merged. */
  recall(query: { userId?: string; text: string; limit?: number }): Promise<
    MemoryRecallResult[]
  >;
  /** Delete only within the current user's personal scope; shared stores may enforce stronger policy. */
  forget(id: string, userId?: string): Promise<void>;

  /**
   * Layer 4 (Fabric) — cross-session context consolidator. Records a post-run summary + key
   * insights (spec: "Runs LLM-driven session extraction post-run"); the host calls this once
   * per completed run, not per message — see NaelaoAgentDO's handleScriptRun.
   */
  recordFabric(entry: {
    userId?: string;
    sessionId: string;
    summary: string;
    keyInsights?: string[];
  }): Promise<{ id: string }>;
  /** spec's `fabric_recall` tool — matched + score-filtered (>0.70 floor) against past summaries. */
  recallFabric(query: {
    userId?: string;
    text: string;
    limit?: number;
  }): Promise<FabricEntry[]>;
  /** spec's `fabric_brief` tool — the N most recent cross-session summaries, no query needed. */
  briefFabric(
    userId: string | undefined,
    limit?: number
  ): Promise<FabricEntry[]>;

  /**
   * Layer 6 (LLM Wiki) — auto-curated concept/entity vault (spec: `wiki-continuous-ingest`).
   * Upsert is keyed on (userId, concept): re-stating a concept refreshes its definition rather
   * than duplicating it, the same merge behavior as Layer 3 structured facts.
   */
  upsertWikiConcept(entry: {
    userId?: string;
    concept: string;
    definition: string;
    relationships?: string[];
  }): Promise<{ concept: string }>;
  lookupWikiConcept(
    userId: string | undefined,
    concept: string
  ): Promise<WikiArticle | null>;
  searchWiki(query: { userId?: string; text: string; limit?: number }): Promise<
    WikiArticle[]
  >;
}

/**
 * Generic named-lock primitive, exposed to scripts via the `lock` prebuilt. Deliberately
 * minimal (acquire/release/status) — Naelao does not ship a bespoke locking mechanism per
 * use case (e.g. "CSV row locking"); an assistant/agent composes its OWN concurrency
 * strategy out of this primitive (a script that acquires a lock keyed by row number before
 * writing, checks/aborts if not granted, releases after). Backed by ConcurrencyDO,
 * generalized beyond its original sub-agent-tree-gating use.
 */
export interface LockGateway {
  acquire(params: {
    key: string;
    holderId: string;
    limit?: number;
    ttlMs?: number;
  }): Promise<{
    granted: boolean;
    acquired?: boolean;
    active: number;
    heldBy?: string;
    remainingMs?: number;
    limit?: number;
    degraded?: boolean;
    fencingToken?: number;
  }>;
  renew?(params: { key: string; holderId: string; fencingToken: number; ttlMs?: number }): Promise<{ renewed: boolean; expiresAt?: number }>;
  publishWorkspace?(params: {
    key: string; holderId: string; fencingToken: number; path: string;
    operation: "write" | "delete"; expectedHash: string | null; contentBase64?: string;
    metadata?: Record<string, string>; contentType?: string;
  }): Promise<{ hash?: string; deleted?: boolean; etag?: string; fencingToken: number }>;
  release(params: { key: string; holderId: string; fencingToken: number }): Promise<void>;
  status(key: string): Promise<{ active: number }>;
}

export interface DocumentNodeLeaseGateway {
  claim(params: { projectId: string; nodeId: string; holderId: string; holderType: "HUMAN" | "AGENT" }): Promise<{ acquired: boolean; heldBy?: string; holderType?: string }>;
  renew(params: { projectId: string; nodeId: string; holderId: string; holderType: "HUMAN" | "AGENT" }): Promise<{ renewed: boolean }>;
  release(params: { projectId: string; nodeId: string; holderId: string; holderType: "HUMAN" | "AGENT" }): Promise<{ released: boolean }>;
}

/** Optional completion for small prebuilt maintenance tasks; agent reasoning stays in GatewayReasoner. */
export interface LlmCallerGateway {
  /**
   * A plain single-turn completion, for prebuilts that do their own small LLM work rather than
   * reasoning (today: project-journal compaction condensing old activity into an archive).
   * Optional — a caller without it degrades to that op's non-LLM fallback rather than failing,
   * matching how every other optional gateway in this file behaves.
   */
  complete?(args: {
    model: string;
    prompt: string;
    maxTokens?: number | undefined;
  }): Promise<{
    text: string;
    tokens_used: number;
    input_tokens: number;
    output_tokens: number;
  }>;
}

/**
 * Local-machine-as-container (spec "Local PC as a Container Target", gap G-3; §A1.17 Phase M).
 * Relays a grant-checked op (read_file/write_file/exec) to a builder's own machine over the
 * WebSocket tunnel LocalTunnelDO holds. `userId` addresses WHICH (space, user) tunnel to use —
 * the local-machine prebuilt resolves it from the matching grant's own user_id, never from a
 * caller-supplied field. Grant checking happens entirely in the prebuilt, before this gateway is
 * ever called; this interface has no opinion on what an op's params mean.
 */
export interface LocalTunnelGateway {
  list(): Promise<import("@naelao/agent-sdk").NamedMachine[]>;
  /** Resolve one already selected machine without broad registry discovery. */
  lookup(machineId: string): Promise<import("@naelao/agent-sdk").NamedMachine>;
  exec(params: {
    machine: string;
    requestId?: string;
    op: string;
    params: Record<string, unknown>;
    /** A long job: answers at once with a request id and runs for up to this many minutes (D16.M4.2). */
    jobMinutes?: number;
  }): Promise<{ ok: boolean; status?: string; request_id?: string; run_id?: string; result?: unknown; error?: string }>;
  status(machine: string): Promise<{ connected: boolean }>;
  requestStatus(machine: string, requestId: string, originalRunId?: string, page?: number): Promise<unknown>;
  cancel(machine: string, requestId: string): Promise<unknown>;
}

/**
 * §A1.17 Phase R: the container side of the explicit multi-workspace model — R2 (always
 * available, small/text files, durable across restarts) and the Tier-5 container's own local
 * disk (large/binary/stateful-capable, but only persists while that specific container instance
 * stays warm) are DIFFERENT filesystems an agent explicitly moves files between via the
 * `workspace` prebuilt's copy/move/list ops, rather than one being silently kept in sync with
 * the other on every call. This gateway is only the container half; the R2 half of a copy is an
 * ordinary R2 read/write in that same prebuilt (same bucket/prefix Tier 1's r2-workspace uses) —
 * there is no DO-side R2 logic left in DynamicSandboxDO at all. Addressed the SAME way
 * code-runner.ts's runContainer addresses the DO for /exec (sandbox:{space}:{project|_assistant}),
 * so copy/list/exec all operate on the one container instance a project's threads share.
 */
export interface ContainerWorkspaceGateway {
  list(): Promise<{ files: string[] }>;
  read(paths?: string[]): Promise<{ files: Record<string, string> }>;
  write(files: Record<string, string>, expectedHashes?: Record<string, string | null>): Promise<{ ok: boolean }>;
  remove(paths: string[], expectedHashes?: Record<string, string | null>): Promise<{ ok: boolean }>;
}

/**
 * HITL (Human-in-the-Loop) gateway interface (spec §10 / CLAUDE.md task #10).
 * Injected by NaelaoAgentDO when HITL_APPROVAL_DO is bound; absent in unit tests.
 */
export interface HITLGateway {
  /**
   * Pause execution and wait for a human to approve or reject the named action.
   *
   * Three outcomes, not two. `approved: false` means a human said no. `pending: true` means
   * nobody has answered YET and the request is still open — the run must suspend, not fail.
   * Collapsing those two into one boolean is what made "human in the loop" mean "the human has
   * a few seconds to answer or the action is refused": an owner who is asleep, at work, or
   * simply on another screen could never approve anything, and the agent reported their absence
   * as a refusal. An autonomous business that must ask before a payout or an ad spend cannot
   * work on that timescale.
   */
  requestApproval(params: {
    runId: string;
    sessionId: string;
    actionName: string;
    actionInput: Record<string, unknown>;
    description: string;
    /** Verified owner of a guest bot, when this action is outside its accepted group preset. */
    approverUserId?: string;
    /** The active group and guest bot whose authority must still exist when decided/resumed. */
    approvalGroupThreadId?: string;
    approvalGuestBotId?: string;
    /** How long to hold the request open for an answer before reporting `pending`. */
    inlineWaitMs?: number;
  }): Promise<{
    approvalId: string;
    approved: boolean;
    pending?: boolean;
    expiresAt?: number;
    reason?: string;
  }>;
  /** Ask the person's app to run one of its app tools; the run suspends until the app sends the result. */
  requestAppTool?(params: {
    runId: string;
    sessionId: string;
    name: string;
    args: Record<string, unknown>;
    source: string;
  }): Promise<{ callId: string; expiresAt?: number } | { callId?: undefined; reason: string }>;
  /** Ask the person for a free-form answer and suspend until it is submitted. */
  requestQuestion?(params: {
    runId: string;
    sessionId: string;
    question: string;
    options?: string[];
    questions?: Array<{ question: string; options?: string[] }>;
  }): Promise<{
    questionId: string;
    answer?: string;
    pending?: boolean;
    expiresAt?: number;
    reason?: string;
  }>;
}

/**
 * A record of actions that have actually been executed, so the same one is never executed twice.
 *
 * The gap this closes is replay. A run can be re-entered — a Workflow restart, or a resume after
 * someone approves a gated action hours later — and re-entering means the loop walks the task
 * again from the top. Handing the model its completed steps helps it not to repeat them, but
 * "the model should know better" is not a guarantee, and the cost of being wrong is a second
 * email, a second charge, a second payout.
 *
 * This is the ledger half of the durable-execution pattern (Palantir's Orchestrator names it
 * exactly that): an action is recorded when it runs, and a later attempt at the SAME action with
 * the SAME arguments under the SAME ledger key returns the recorded result instead of executing.
 * The ledger key is what ties an original run to its own resumes — a genuinely new run doing the
 * same work again is ordinary, and must not short-circuit.
 *
 * Optional: an unwired ledger degrades to today's behavior (the model's judgment plus the
 * within-run repeat guard), never to a blocked run.
 */
export interface ActionLedger {
  /** Reserve an operation before external effects. A held claim requires reconciliation. */
  claim?(key:string,actionName:string,paramsHash:string):Promise<boolean>;
  /** The recorded result of this exact action, if it has already run under this key. */
  lookup(
    key: string,
    actionName: string,
    paramsHash: string
  ): Promise<ScriptRunResult | null>;
  /** Persist the first outcome. An unconfirmed receipt leaves the claim held for reconciliation. */
  record(
    key: string,
    actionName: string,
    paramsHash: string,
    result: ScriptRunResult
  ): Promise<void>;
}

/**
 * One committed step of the agent's own plan for THIS run — the Claude-Code-TodoWrite model, not
 * the durable per-project `tasks` DAG (which is for coordinating work ACROSS agents/runs and lives
 * in SpaceDO). A plan is run-scoped: it exists to keep a multi-step agent honest about finishing
 * what it said it would do before it stops. See the `plan` prebuilt and loop.ts's plan gate.
 */
export interface PlanStep {
  /** Stable id (an index-derived slug), so complete_step can name a specific step. */
  id: string;
  text: string;
  done: boolean;
  status?: "pending" | "active" | "completed";
  runtimeCapability?: string;
  runtimeConfidence?: number;
}

/**
 * The live plan for the current run. A single mutable object shared by reference between the `plan`
 * prebuilt ops (which write it — plan.set/add_step/complete_step) and the loop (which reads it at
 * terminal-decision time to refuse a premature stop). Run-scoped: the loop creates it fresh per run
 * and reconstructs it from resumeSteps on a resume, so a plan set before an approval-suspend
 * survives the resume. Absent on env until the loop initializes it.
 */
export interface PlanState {
  steps: PlanStep[];
  /** What the model wants to keep when older tool output is cleared (plan.save_state). */
  notes?: string;
  editing?: boolean;
}

/** Everything the engine needs from the host (NaelaoAgentDO) to operate. */
export interface ScriptEngineEnv {
  /** The chat this run answers, when there is one: what the bot writes can point back to it. */
  sourceChatId?: string;
  /** Pinned socket factory for shell curl (D14-04). Absent means shell curl fails closed. */
  egressConnector?: import("@naelao/security").SocketConnector;
  /** D14.M1.4: the Space's typed spending and messaging limits, checked before approval. */
  checkActionLimits?: (request: import("./action-limit-host.js").ActionLimitRequest) => Promise<import("./action-limit-host.js").ActionLimitVerdict>;
  /** The Space's owner-written egress grants (D14.M3.2). Read once per run, on first use. */
  loadEgressPolicy?: () => Promise<import("@naelao/security").SpaceEgressPolicy>;
  /** Hosts covered by the `Bash.network` answer for the invocation that is about to run; cleared at every gate. */
  approvedEgressHosts?: string[];
  /** Set for a schedule's own run and its helpers: nobody is there, but lookups run unasked as the owner's would. */
  scheduleRules?: import("./delegation-contract.js").ScheduleRules;
  /** Who started this run, for the made-up-address rule (spec P29.02). Set by the host. */
  runOrigin?: import("./web-addresses.js").RunOrigin;
  /** Where this run stands: what it has read and which addresses it saw. Created by the loop. */
  webAddresses?: import("./web-addresses.js").AddressState;
  /** Shell commands the loop let run unasked because they only read. The shell holds each to that: no other
   *  platform command, no network, no container. */
  readsOnlyShellCommands?: Set<string>;
  /** False for a lookup the person asked to approve: a command that ran unasked may not make it either. */
  heldShellMayRun?: (operation: string) => boolean;
  /** Set while a shell call runs: whether the person is not asked about this send, or was shown it. */
  shellMaySend?: (words: readonly string[], operation: string | undefined, params: Record<string, unknown>) => boolean | Promise<boolean>;
  /** `JUST_BASH_ENABLED === "true"`, resolved by the host. Tier 1 `Bash` then runs in the real just-bash interpreter
   * (heredocs, `mkdir -p`, full redirection, coreutils); anything it cannot run still escalates as before. */
  justBashEnabled?: boolean;
  /** ShellSqliteDO namespace: backs `sqlite3` in the just-bash shell (one DO per scope + database path). */
  shellSqlite?: DurableObjectNamespace;
  /** Host-observed chat widget events created during this run; handlers execute after the run. */
  widgetHostEvents?: WidgetHostEvent[];
  /** Host-verified, exact-card consent; absent until the publication approval bridge is wired. */
  authorizeBlackboardPublication?: (card: Readonly<Record<string, unknown>>) => Promise<boolean>;
  authorizeBlackboardAction?: (action: string, params: Readonly<Record<string, unknown>>) => Promise<boolean>;
  steeringParentDoId?:string;
  /** Starts a plan as its own turn after this one's reply. Set only for a signed-in person's own chat. */
  startBackgroundGoal?: (objective: string, tasks: unknown) => Promise<string>;
  /** Long plans go to the background unasked: only when nobody is waiting on this request for the result. */
  backgroundLongPlans?: boolean;
  /** Server-resolved per-worker session token ceiling from the tenant's subscription plan. */
  workerTokenBudget?: number;
  /** Canonical AVOS/Cowork mode resolved by the host; both modes share this kernel. */
  templateMode?: import("@naelao/agent-sdk").OperatingModeDispatch["templateMode"];
  /** Immutable compliance posture for this run. Egress-capable gateways must be absent and the
   * code runner must reject cloud/browser/network backends when this is true. */
  airGappedOnly?: boolean;
  /** Optional OpenRouter decision sentry. Callers must retain deterministic fail-closed policy
   * when it is absent, unavailable, or returns a low-confidence answer. */
  fastDecision?: import("@naelao/agent-sdk").FastDecisionGateway;
  /** D07.P16.b: one billed, tool-free planner call over finished worker results. */
  completePlanReview?: (input: { system: string; prompt: string; maxTokens: number }) => Promise<string>;
  /** D12.M6.1: the billed picture call, set by the host when pictures can be made. */
  generateImage?: (prompt: string, references?: import("./image-generate.js").ReferencePicture[]) => Promise<import("./image-generate.js").GeneratedImage>;
  askModel?: (prompt: string, picture?: { base64: string; mimeType: string }) => Promise<string>;
  /** Speech to text, admitted and settled like dictation. */
  transcribeAudio?: (bytes: Uint8Array, mimeType: string) => Promise<{ ok: true; text: string } | { ok: false; reason: string }>;
  /** Files of the pictures this run made, so its answer can show them. */
  madePictures?: string[];
  /** Voice messages this run made, delivered with its answer. */
  madeSounds?: string[];
  speak?: (text: string) => Promise<ArrayBuffer>;
  /** Test-only Decisions adapter, consumed only by the host goal-evidence verifier. It must not
   * influence planning, routing, or any other system decision. */
  testGoalVerificationDecision?: import("@naelao/agent-sdk").FastDecisionGateway;
  /** Append-only execution telemetry used to prove, rather than assume, tier distribution. */
  recordExecution?: (event: { operation: string; tier: ExecutionTier; engine?: string; durationMs: number; ok: boolean; tokensUsed: number }) => void;
  /** Host adapters for declarative, validated per-step context and verification hooks. */
  pipelineRuntime?: import("./step-pipeline.js").PipelineRuntime;
  /** R2 bucket holding the skill library (spaces/{spaceId}/scripts/...). */
  scriptsBucket: R2Bucket;
  /** R2 bucket for the agent's persistent workspace (spaces/{spaceId}/workspace/...).
   *  Defaults to scriptsBucket when not separately provisioned. */
  workspaceBucket?: R2Bucket;
  /** Host-retained raw bucket handle for immutable, non-workspace handoff blobs. */
  immutableArtifactBucket?: R2Bucket;
  /** Read-only canonical manifest adapter for project workspaces during unified-mode transition.
   *  Legacy R2 reads are used only until the coordinator creates its first branch head. */
  workspaceManifestRead?: () => Promise<{
    head: { branch: string; revision: number; manifestHash?: string; updatedAt: string };
    entries: Array<{ path: string; sha256: string; size: number; executable: boolean; objectKey: string; contentType?: string }>;
  } | null>;
  /** Bounded per-file revision metadata for the coordinator-backed workspace history tool. */
  workspaceHistoryRead?: (input: { path: string; afterRevision?: number; limit?: number }) => Promise<{
    branch: string; path: string; headRevision: number; cursor: number; hasMore: boolean; resetRequired: boolean;
    versions: Array<{ revision: number; updatedAt: string; sha256?: string; size?: number; contentType?: string; deleted: boolean }>;
  }>;
  /** Reads one retained manifest version after validating the scoped manifest and content hash. */
  workspaceRevisionRead?: (input: { path: string; revision: number }) => Promise<{
    revision: number; sha256: string | null; bytes: Uint8Array | null; contentType?: string; deleted: boolean;
  } | null>;
  /** D07.P15.d.1: the activity-board rows this person may see, read at call time. Null when the board cannot be read. */
  /** P24.13b: the bot says something in a shared project that it and the person belong to. */
  sayInProject?: (project: string, message: string) => Promise<import("../communications/project-chat-post.js").ProjectPostResult>;
  /** P24.13c: sends a note to the person's other sessions of this bot ("all" or one id). */
  tellSessions?: (wanted: string, message: string, stop: boolean) => Promise<Array<{ session_id: string; delivered: boolean; working: boolean; stopped: boolean }>>;
  projectSessionsRead?: () => Promise<Array<import("./session-notifications.js").NoticeRow> | null>;
  /** Trusted per-run reservation for a bounded persistent-planner excerpt response. */
  /** D07.P15.e: one billed, tool-free summary of another session's stored messages. */
  summarizeOtherSession?: (input: { sessionId: string; question: string }) => Promise<import("./session-ask.js").SessionAskResult>;
  consumePlannerExcerptBudget?: (maxBytes: number) => boolean | Promise<boolean>;
  /** Project-scoped writer critical section shared with the explicit legacy migration barrier. */
  withProjectWorkspaceMutation?<T>(operation: () => Promise<T>): Promise<T>;
  /** Canonical publisher available only for an isolated checked workspace branch. */
  publishWorkspaceChecked?: (input: {
    key: string;
    bytes: Uint8Array | null;
    expectedHash: string | null;
    contentType?: string;
  }) => Promise<{ hash: string | null; revision: number; deleted: boolean }>;
  /** Host-provided multimodal analyzer. Media bytes never leave through the text reasoner. */
  videoSkillAnalyzer?: {
    analyze(input: { data: ArrayBuffer; contentType: string; description?: string }): Promise<VideoSkillAction[]>;
  };
  /** Explicitly scoped Workers AI translation primitive. Omitted for air-gapped runs. */
  translateText?: (input: { text: string; sourceLanguage: string; targetLanguage: string }) => Promise<unknown>;
  /** Vectorize index for script.find (optional — engine degrades to tag/text search). */
  vectorIndex?: VectorIndex;
  embedder?: Embedder;
  /** Embeds many texts at once, to rank a large app's tools by meaning (D11.8.14). Omitted for air-gapped runs. */
  embedTexts?: (texts: string[]) => Promise<number[][]>;
  /** Counts what a search by meaning paid the embedding host toward the usage of the person who asked. */
  recordSearchUsage?: (spent: { tokens: number; usd: number }) => Promise<void>;
  /** Runner for stored-code tiers (T2-T5). Optional — T1 always works without it. */
  codeRunner?: TieredCodeRunner;
  /** Set by the host tool surface; guest RPC cannot grant native execution. */
  nativeExecutionAllowed?: boolean;
  onToolOutput?: (output: { stdout: string; stderr: string }) => void;
  codeGrantIsActive?: (scope: Readonly<import("@naelao/agent-sdk").CodeInvocationScope>) => Promise<boolean>;
  codeAuthorize?: import("@naelao/agent-sdk").ScopedCodeRpcOptions["authorize"];
  codeDispatch?: import("@naelao/agent-sdk").ScopedCodeRpcOptions["dispatch"];
  codeTools?: () => readonly import("@naelao/agent-sdk").CodeModeTool[];
  codeProxyRequest?: (scope: Readonly<import("@naelao/agent-sdk").CodeInvocationScope>, input: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;
  /** Dispatches `runtime:"workflow"` scripts to a durable CF Workflow. Optional — such scripts
   *  fail closed with an honest "unavailable" when absent, same precedent as codeRunner. */
  workflowRunner?: WorkflowRunner;
  /** Service bindings used by prebuilt scripts. */
  knowledgeWorker?: Fetcher;
  spacesWorker?: Fetcher;
  notificationsWorker?: Fetcher;
  /** Sandboxes control plane for owner-consented customer-owned Agent37 specialist tools. */
  sandboxesWorker?: Fetcher;
  /** Host checks current template/user settings before assistant channel use. */
  assistantChannelAllowed?: (channel: import("@naelao/agent-sdk").AssistantChannel) => Promise<boolean>;
  /** The agents worker's own self-binding (AGENTS_WORKER), used for authenticated host operations. */
  agentsWorker?: Fetcher;
  /** Billing worker — holds Lemon Squeezy creds + Naelao store; the only money-in path. */
  billingWorker?: Fetcher;
  /** MCP hub worker — registry + tool proxy for external-platform connectors (mcp-connector). */
  mcpHubWorker?: Fetcher;
  /** Credentials worker — a prebuilt operation may inspect the caller's own
   *  credential list to detect a connected third-party payment provider. */
  credentialsWorker?: Fetcher;
  /** Artifact worker — agent-authored deliverables (rendered HTML, a report), space-scoped R2
   *  storage distinct from r2-workspace's own scratch files. The `artifacts` prebuilt degrades
   *  honestly when unbound. */
  artifactWorker?: Fetcher;
  /** Host-provided primitives for sub-agent / workflow prebuilt scripts. */
  orchestration?: OrchestrationHooks;
  /** HITL approval gateway — present when HITLApprovalDO is wired up. */
  hitlGateway?: HITLGateway;
  /** The visible chat session a delegated worker's approvals and questions are filed under, so they
   *  appear in the person's chat while the run is live instead of under the hidden worker session. */
  approvalSessionId?: string;
  /** The person's chat a delegated helper works for. Its search across chats starts there. */
  parentSessionId?: string;
  /** Search across chats stays in this one: others can read it, or a schedule fired the run. */
  searchThisChatOnly?: boolean;
  /** Exactly-once record of executed actions — present when the host provides one. See
   *  ActionLedger for why "the model can see it already ran" is not on its own a guarantee. */
  actionLedger?: ActionLedger;
  /**
   * The current run's plan (Claude-Code TodoWrite-style checklist) — a mutable object the loop
   * initializes at the start of every L3/L4 run and the `plan` prebuilt ops write to. Shared by
   * reference so the loop can enforce "don't stop with incomplete plan steps" against the SAME
   * state the model updated. Set by runScriptLoop, never by the host — a caller/test that never
   * runs the loop leaves it absent, and the plan ops degrade to a clear "no active run" message.
   */
  plan?: PlanState;
  /**
   * Called after a project workspace file is written or removed, so the host can fire a
   * `workspace.file_changed` event.
   *
   * This is what turns a file into a handoff between projects: the lead-generation agent records
   * a customer, that write fires the event, and a no-code rule wakes the agent that owns the next
   * stage. Passing the work as an event payload instead would leave the receiving agent with only
   * a message to remember — a file is state both sides can re-read, and it outlives the run that
   * produced it.
   *
   * Fire-and-forget by contract: the write has already succeeded by the time this is called, and
   * a listener failing must never turn it into a failure. Absent when the host wires no events.
   */
  onWorkspaceChange?: (change: {
    path: string;
    operation: "write" | "delete";
    /** True only when the host operation used a create-only CAS (no prior file hash). */
    created?: boolean;
  }) => Promise<{ commit_oid?: string } | void>;
  /** Set by the host callback and consumed by the loop immediately after the tool completes. */
  lastWorkspaceCommitOid?: string;
  /** Runs the SAME Memory OS maintenance pass (decay/promote/prune) the client-driven
   *  POST .../sessions/:id/compact HTTP route triggers — as a tool the model itself can call mid-
   *  run (see the `memory` prebuilt's `memory.compact` op), not only from the shell UI. Present
   *  whenever the host DO wires it (always, in practice — see NaelaoAgentDO.buildScriptEngineEnv);
   *  the op degrades honestly rather than throwing when it isn't. */
  compactMemory?: () => Promise<unknown>;
  /** Generic named-lock primitive — present when CONCURRENCY_DO is wired up (the `lock`
   *  prebuilt reports itself degraded, not unavailable, when absent — see LockGateway). */
  lockGateway?: LockGateway;
  /** Human-vs-agent semantic document edit leases. Absent means semantic edits fail closed. */
  documentNodeLeaseGateway?: DocumentNodeLeaseGateway;
  /** Local-machine-as-container (§A1.17 Phase M) — present when LOCAL_TUNNEL is wired up. The
   *  `local-machine` prebuilt reports itself unavailable, not degraded, when absent (unlike
   *  lockGateway, there's no safe fallback behavior for "pretend the local machine exists"). */
  localTunnel?: LocalTunnelGateway;
  /** One look or one input on this Project's cloud desktop. Absent where the run may not use it. */
  cloudDesktop?: (input?: Record<string, unknown>, ifSafe?: boolean) => Promise<{ ok?: boolean; error?: string; result?: unknown }>;
  /** Whether the desktop is already on, and whether an input would do nothing but look around. */
  cloudDesktopOpen?: () => Promise<boolean>;
  cloudDesktopSafe?: (input: Record<string, unknown>) => Promise<boolean>;
  /** Set by the approval gate when it let an input through unasked: the desktop checks it again as it acts. */
  cloudDesktopGuard?: boolean;
  /** Explicit, scoped transfer to an installed Cloudflare sidecar's private filesystem. */
  transferContainerArtifact?: (input: { installationId: string; direction: "import" | "export"; path: string; requestId: string;
    digest?: string; expectedHash?: string | null; workspacePath?: string }) => Promise<{ request_id: string; direction: "import" | "export"; path: string; digest: string; bytes: number; status: "complete" | "indeterminate" }>;
  /** Records a checked workspace publication conflict against the durable sidecar transfer receipt. */
  reportContainerArtifactTransferOutcome?: (input: { installationId: string; requestId: string; outcome: "workspace_publication_conflict" | "workspace_published";
    workspacePath: string; expectedHash: string | null }) => Promise<void>;
  executionSessions?: import("../tunnels/execution-sessions.js").ExecutionSessions;
  /** Long jobs on connected computers that any later run of this person can read. */
  environmentJobs?: import("../tunnels/environment-jobs.js").EnvironmentJobs;
  /** Host evidence only: no managed compute binding is deployed. Not a budget/permission override. */
  managedEnvironmentsUnavailable?: boolean;
  /** Atomically reserve one plan credit for a bounded external environment action. */
  reserveExternalEnvironment?: (reservationId: string) => Promise<void>;
  /** Settle accepted external work or release a reservation proven not to have dispatched. */
  finalizeExternalEnvironment?: (reservationId: string, action: "settle" | "release", usedCredits?: number) => Promise<void>;
  /** §A1.17 Phase R — the container half of the explicit multi-workspace model. Present when
   *  DYNAMIC_SANDBOX is wired up; the `workspace` prebuilt reports itself unavailable, not
   *  degraded, when absent (same posture as localTunnel — no safe fallback for "pretend the
   *  container exists"). */
  containerWorkspace?: ContainerWorkspaceGateway;
  resolveContainerCommand?: (command: string) => Promise<import("./container-policy.js").InstalledContainer | undefined>;
  /** Host-side resolver for worker-board runtime labels; never accepts model-selected images. */
  resolveContainerCapabilities?: (required: readonly string[]) => Promise<import("./container-policy.js").InstalledContainer | undefined>;
  /** System One classifies all worker board items together after an edit transaction closes. */
  classifyPlanRuntimes?: (input: { steps: readonly PlanStep[]; availableTools: readonly string[] }) => Promise<Array<{ stepId: string; capability?: string; confidence: number; resourceKey?: string }>>;
  /** Names/descriptions of this worker's installed domain skills; never sent to its parent planner. */
  planWorkerCapabilities?: string[];
  /** The current agent's configured prebuilt set; leaf workers may only receive a signed subset. */
  workerPrebuiltCapabilities?: string[];
  /** Owner-configured OpenRouter worker policy; model cards are refreshed for every run. */
  workerModelPool?: {
    modelIds: string[];
    selectionMode: "automatic" | "planner";
    inputUsdPerMillion?: number;
    outputUsdPerMillion?: number;
  };
  /** Reads the worker pool's live cards, for a run that did not need them at the start. */
  loadWorkerModelCandidates?: () => Promise<void>;
  /** Platform-payer admission evidence of THIS run; children inherit it (see inheritPlatformPayerEvidence). */
  openRouterPayerEvidence?: import("../shared/openrouter-model-catalog.js").OpenRouterModelCandidate;
  workerModelCandidates?: Array<{
    model: string;
    name: string;
    description?: string;
    contextLength?: number;
    promptPriceUsdPerToken?: number;
    completionPriceUsdPerToken?: number;
    inputModalities?: string[];
    outputModalities?: string[];
    supportedParameters?: string[];
    catalogObservedAt?: string;
  }>;
  /** Owner-declared capability metadata from the exact authorized named local machine. */
  privateWorkerModels?: import("@naelao/agent-sdk").MachineModelProfile[];
  /** Host resolves advisory capability labels to the current authorized installation. */
  activatePlanRuntime?: (capability?: string) => Promise<void>;
  /** Best-effort exact prewarm for the next planned worker step; never authorizes execution. */
  prewarmPlanRuntime?: (capability?: string, target?: { runId?: string; workspaceBranch?: string }) => Promise<{ warmed: boolean; error?: string }>;
  /** Runtime pin selected by the host from a classified worker-board step. */
  planContainerInstallationId?: string;
  /** Signed host recommendation applied to this worker's managed environment selection. */
  preferredRuntimeCapability?: string;
  containerRuntimeInventory?: () => Promise<{ installed: import("./container-policy.js").InstalledContainer[]; catalogue: import("./container-catalogue.js").ContainerImageManifest[];
    projectRuntimeImages?: Array<{ image: string; capabilities: readonly import("./container-policy.js").ProjectRuntimeCapability[] }> }>;
  /** Memory OS (structured facts + episodic + semantic recall) — present when the host DO
   *  has initialized its memory tables. Absent in environments that haven't wired it yet. */
  memoryStore?: MemoryStore;
  /** Optional shared model completion for bounded maintenance operations such as project journal compaction. */
  llmCaller?: LlmCallerGateway;
  /** D14.M4.2: set by the host only when the classifier flag is on. */
  toolResultJudge?: (excerpt: string) => Promise<boolean>;
  /** Host-scoped document tasks; provider usage settles independently at its actual model price. */
  documentProcessor?: import("@naelao/agent-sdk").DocumentProcessingGateway;
  /** Pilot flag for automatic specialist summaries; explicit document tools have their own admission. */
  specialistCompactionEnabled?: boolean;
  /** Identity for scoping R2 keys + Vectorize filters. */
  spaceId: string;
  agentId: string;
  tenantId: string;
  /** Host-verified transcript for this run. Conversation tools must not accept a model-chosen
   *  session as authority to read a different thread. */
  currentSessionId?: string;
  /** Optional host-owned transcript source for channel threads stored locally by the Agent DO.
   *  It takes no caller-selected session argument, so it can only expose the active channel
   *  conversation. */
  loadCurrentConversation?: (options?: { beforeId?: string; limit?: number }) => Promise<{
    messages: Array<{ id?: string; role: string; content: string; created_at?: string }>;
    complete: boolean;
    error?: string;
    nextCursor?: string;
  }>;
  /** Host-owned session scope for private temporary tool logs. */
  outputSessionId?: string;
  /** Host-owned durable index that physically deletes encrypted tool logs after their TTL. */
  scheduleToolOutputExpiry?: (storageKey: string, expiresAt: number) => Promise<void>;
  localModelMachine?: string;
  delegationDepth?: 1 | 2 | 3;
  delegationPlanner?: boolean;
  /** Set only by the host after validating the signed worker delegation contract. */
  workerSessionId?: string;
  rootRunId?: string;
  /** Unique attempt identity used as the holder for automatic multi-file workspace locks. */
  runId?: string;
  /** Ephemeral Tier 1 Bash cwd/exported environment, scoped to this host-created run ID. */
  tierOneShellState?: { runId: string; cwd: string; environment: Record<string, string> };
  /** Server-verified group thread. When set, workspace operations use an isolated group R2 prefix instead of the bot's private project workspace. */
  groupWorkspaceId?: string;
  /** P24.09d: the run's memory store is the shared Project's own, so the bot may add to and read it. */
  sharedProjectMemory?: boolean;
  /** P24.10: this shared Project reply may start the bot's installed extension workflows. */
  sharedProjectWorkflows?: boolean;
  /** Set only for a shared Project reply: that Project's task board, as the member who asked. */
  /** A full-access Project reply may use the accounts connected for that Project. */
  /** The host lets this bot draft an extension for a person to review. */
  extensionDrafts?: boolean;
  projectApps?: (request: import("../communications/project-app-request.js").ProjectAppRequest) => Promise<unknown>;
  /** A Project reply may run shell commands over the Project's files. */
  projectShell?: boolean;
  /** A Project reply searches the Project's documents, never the answering bot's own. */
  knowledgeProjectId?: string;
  projectTasks?: (call: { method: "GET" | "POST"; path: string; body?: Record<string, unknown> }) => Promise<unknown>;
  /** Cross-owner invocations are limited to the shared transcript/group workspace and public web reads. */
  groupMemberInvocationReadOnly?: boolean;
  /** Guest-only capability derived from current Spaces group authority. Every mutation stays in
   * the isolated group workspace; named-target mode is further restricted to its accepted path. */
  groupGuestFileAccess?: "read_only" | "shared_files_add_only" | "edit_named_target" | "full";
  groupGuestTargetPath?: string;
  /** One file outside that target that the guest bot's owner approved for this call (D04.M3.3). */
  groupGuestApprovedPath?: string;
  /** Fresh server-side membership check required immediately before guest group R2 mutation. */
  assertGroupGuestAuthorityCurrent?: () => Promise<void>;
  /** Group guests may discover connected-app calls, but dispatch requires a one-use owner approval. */
  groupGuestOwnerApprovalRequired?: boolean;
  /** One-use capability installed only after exact owner approval; consumed by one matching call. */
  consumeGroupGuestOwnerApproval?: (operation: string, params: Readonly<Record<string, unknown>>) => boolean | Promise<boolean>;
  /** Per-bot app permissions (bot_app_grants) applying to this run's bot: business rows plus the
   *  acting member's own personal rows. Loaded once at run start; the MCP hub re-checks live. */
  botAppGrants?: ReadonlyArray<{ app_key: string; project_id: string; owner_user_id: string; level: string }>;
  /** Names of the Space's connected apps, so a tool search can point to them. */
  connectedApps?: string[];
  /** One-use capability installed by the loop after the approval flow approved one asks_first
   *  connector call; consumed by the matching mcp.call. */
  /** One use: the exact write-guard text the loop has judged as needing no grant, or that a person approved. */
  writeCleared?: string;
  consumeAppGrantApproval?: (operation: string, params: Readonly<Record<string, unknown>>) => boolean;
  /** One-use binding from the resolved approval subject to its exact connected-app draft send. */
  consumeConnectedDraftApproval?: (params: Readonly<Record<string, unknown>>) => { recipient: string; subject: string; body: string } | undefined;
  taskId?: string;
  validateWorkspaceMutation?: (input: { key: string; bytes: Uint8Array; runId?: string }) => Promise<void>;
  artifactValidationState?: { workKey?: string; sessionId?: string; actionName?: string; actionInput?: Record<string,unknown>; pending?: { approvalId: string; expiresAt?: number; diagnosticId: string } };
  /** Host cancellation propagated into paid browser/container operations. */
  executionSignal?: AbortSignal;
  /** Optional isolated artifact branch. When present, workspace operations use a branch-scoped
   * R2 prefix so speculative workers cannot mutate the shared project workspace. */
  workspaceBranch?: string;
  /** Host-verified exact deliverable paths for a delegated task. An empty list grants no files. */
  workspaceFileScope?: string[];
  /** Host-verified knowledge base scopes for this worker session. */
  knowledgeScopes?: Array<"space" | "project">;
  /** For minting the internal HMAC token any direct (non-router) service-binding call to
   *  another worker (spacesWorker, knowledgeWorker, ...) needs — see mintInternalToken,
   *  @naelao/http. Optional so environments that never make such a call (most script tests)
   *  don't need to supply it. */
  platformSecret?: string;
  /** Signed grant and immutable human subject for destructive operations. */
  mutationGrant?: string;
  humanInvokerId?: string;
  /** Atomically consumes a verified single-use destructive grant in durable state. */
  consumeMutationGrant?: () => Promise<boolean>;
  /** The end-user this run is on behalf of (set per /script/run call). Scopes the user model
   *  (Memory OS) and per-(channel,user) sessions. Absent for space-level/system-triggered runs. */
  userId?: string;
  /**
   * §A1 connector default-vs-personal switch: this session's chosen mode per connector id
   * ("business" — the default, use the shared account; "personal" — require the caller's own
   * connected account, refuse rather than silently fall back). Read once by NaelaoAgentDO at run
   * start (best-effort GET to SpaceDO's connector-mode store) and forwarded by the mcp-connector
   * prebuilt as `x-naelao-connector-scope` on each mcp-hub call for the referenced server. Absent
   * entries (the common case — most connectors never had a user switch away from business) mean
   * "resolve exactly as before this feature existed."
   */
  connectorAccountMode?: Record<string, "business" | "personal">;
  /** The run answers in a group chat: connectors use the shared business account only, never the
   *  asker's own personal account (that stays for their private chat). */
  sharedChat?: boolean;
  /** P30.04: writes one audit entry about an action. Throws if it could not be written. */
  auditAction?: (entry: import("./action-audit.js").ActionAuditEntry, from: ScriptEngineEnv) => Promise<unknown>;
  /** P30.04: connected accounts this run has already been logged as using. */
  auditedAccounts?: Set<string>;
  /** The person this run acts for in private; their own app accounts answer only then. */
  privateConnectionUser?: string;
  /** With no asking person: whose view of other chats the run has (a schedule's creator). See chat-reader.ts. */
  chatReaderUserId?: string;
  /** Tools the person's app declared for this run (AG-UI client or canvas micro-app). Shown to the
   *  bot as `app.<name>`; calling one pauses the run until the app answers. */
  appTools?: Array<{ name: string; description: string; parameters?: Record<string, unknown> }>;
  /** Which app declared appTools: "ag-ui" or "micro-app:<appId>". */
  appToolSource?: string;
  /**
   * The project this run is bound to, when it's an ordinary (project-scoped) Naelao Agent
   * thread rather than the Space Assistant. Determines the R2 workspace prefix (see
   * `workspacePrefix()` below) — every thread's agent in the SAME project shares one
   * filesystem (e.g. a project-wide ledger.csv), while the Space Assistant's workspace stays
   * space-wide. Absent = space-scoped (the Space Assistant, or a legacy unscoped run).
   */
  projectId?: string;
  /** A space-wide extension gets a durable workspace in the Space Workspace namespace. It is
   *  deliberately separate from the Space Assistant's personal workspace and keyed by the
   *  installation instance, so two extensions cannot see each other's files by default. */
  spaceWorkspaceExtensionId?: string;
  /** Host-verified path grants for the common Space drive. Never accept these from script input. */
  spaceSharedFilesystemGrants?: readonly { path: string; access: "READ" | "READ_WRITE" }[];
  /** Mutable authorization rank shared by the local and project memory stores for this run. */
  memoryRoleRank?: { value: number };
  /**
   * Execution ladder ceiling (1-5) for this run — set on customer-facing bot projects
   * (SpaceDO `projects.execution_ceiling`) so a restricted bot can never use a tier above
   * what the admin configured (e.g. ceiling=2 means "talk and look things up, never touch a
   * container or browser"). Absent = unrestricted (the normal builder-workspace default).
   * Enforced structurally in ScriptToolSurface — not a prompt instruction.
   */
  maxTier?: ExecutionTier;
  /**
   * F-36 — the assistant's clamped effective role when this run acts ON BEHALF OF a specific
   * user in a project (resolved from SpaceDO's `/projects/:id/assistant-access`, the min of
   * that user's own project_members role and the row's assistant_mode). `"viewer"` makes the
   * run read-only: ScriptToolSurface structurally refuses script.create/update/delete,
   * stored-script execution, and any prebuilt op not on the read-safe allowlist (see
   * assistant-access.ts). Absent = unclamped — a system/autonomous run with no acting user,
   * or an acting user whose effective role is editor/owner. A `null` effective role
   * (assistant_mode='none', or a plain non-member) never reaches this env: the run is refused
   * before the engine is invoked. Enforced structurally (the maxTier precedent), not a prompt
   * instruction.
   */
  effectiveRole?: "owner" | "editor" | "viewer";
  /** Verified caller identity is preserved for child billing; mutation clamps are separate. */
  callerRole?: string;
  /** Fresh, audience-filtered owner-approved Space facts for planner context; failures omit context. */
  spaceCoordinationContext?: () => Promise<string | undefined>;
  /**
   * Progressive tool disclosure (Phase 2 item 13) — when true, `available_operations` in the
   * reasoner payload is REDUCED to a small always-visible core set plus `tools.search`/
   * `tools.describe` for discovering the rest, instead of the full grouped dump every turn.
   * Execution itself is UNCHANGED either way — script.run still accepts any enabled operation
   * regardless of whether it was shown, so this can only ever shrink the payload, never block a
   * valid call. Default false (absent) = today's full-disclosure behavior, byte-identical.
   * Deliberately NOT default-on anywhere yet: this session's own history (items 133-139) is a
   * record of how fragile this exact reasoning-loop surface is on the platform's small models,
   * so this ships opt-in per space/run until proven live on a real business. See
   * ScriptToolSurface.disclosureGroups' own doc for the automatic full-disclosure fallback.
   */
  progressiveToolDisclosure?: boolean;
}

/**
 * The single place that decides whether a run's R2 workspace is space-scoped or
 * project-scoped — every workspace-touching prebuilt (r2-workspace, file-manager,
 * observe_filesystem) and any future one must call this rather than re-deriving the prefix,
 * so the space/project boundary is enforced in exactly one place.
 *
 * Group-scoped (`env.groupWorkspaceId` set) takes precedence over project scope and isolates
 * accepted group-file access from every bot owner's private workspace. Space-scoped (`projectId`
 * absent) is the Space Assistant or a legacy unscoped run. Project-scoped means the ordinary
 * bot workspace shared among that bot's private chats.
 */
/** Machine scripts stay outside deliverable prefixes, including branch-scoped runs. */
export function machinePrefix(env: Pick<ScriptEngineEnv, "spaceId" | "projectId" | "workspaceBranch" | "groupWorkspaceId">): string {
  const base = workspacePrefix({ spaceId: env.spaceId, ...(env.projectId ? { projectId: env.projectId } : {}), ...(env.groupWorkspaceId ? { groupWorkspaceId: env.groupWorkspaceId } : {}) }).replace(/workspace\/$/, "avos/");
  return env.workspaceBranch ? `${base}branches/${env.workspaceBranch}/` : base;
}

export function workspacePrefix(
  env: Pick<ScriptEngineEnv, "spaceId" | "projectId" | "workspaceBranch" | "spaceWorkspaceExtensionId" | "groupWorkspaceId">
): string {
  if (env.groupWorkspaceId && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(env.groupWorkspaceId)) {
    throw new Error("groupWorkspaceId contains an invalid identifier");
  }
  if (env.spaceWorkspaceExtensionId && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(env.spaceWorkspaceExtensionId)) {
    throw new Error("spaceWorkspaceExtensionId contains an invalid identifier");
  }
  // Project-installed extensions keep the shared project workspace. A Space-wide extension
  // gets its own Space Workspace only when there is no project scope.
  const base = env.groupWorkspaceId
    ? `spaces/${env.spaceId}/groups/${env.groupWorkspaceId}/workspace/`
    : env.projectId
    ? `spaces/${env.spaceId}/projects/${env.projectId}/workspace/`
    : env.spaceWorkspaceExtensionId
      ? `spaces/${env.spaceId}/space-workspace/extensions/${env.spaceWorkspaceExtensionId}/workspace/`
      : `spaces/${env.spaceId}/workspace/`;
  if (!env.workspaceBranch) return base;
  const branch = env.workspaceBranch.replaceAll("\\", "/");
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/u.test(branch) || branch.includes("..")) {
    throw new Error("workspaceBranch contains an invalid path");
  }
  return `${base}branches/${branch}/`;
}
